"""知页 AI 题库 · Python 3.10+ / Windows."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from datetime import datetime
import argparse, secrets, sqlite3, threading, time, webbrowser, sys, traceback, socket, json
from engine import DEFAULTS, Problem, field, question, prepare, settings, call, encode, clean_answer, ocs_answer
from engine import ApiFailure, ApiTimeout, AccountFailure, ResponseProblem, IncompleteMultiple, split_rows
import math

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
ADMIN = secrets.token_urlsafe(30)
LOCKS = [threading.Lock() for _ in range(64)]
SLOTS = threading.BoundedSemaphore(5)

class FailureGuard:
    """Only transport/HTTP failures count. After cooldown admit one real request."""
    limit = 3
    cooldown = 60

    def __init__(self):
        self.lock = threading.Lock()
        self.failed = self.pending = 0
        self.until = 0
        self.generation = 0

    def _remaining(self):
        return max(0,math.ceil(self.until-time.monotonic()))

    def status(self):
        with self.lock:
            seconds = self._remaining()
            return dict(paused=seconds>0, failures=self.failed, limit=self.limit,
                        retry_after=seconds, recovering=bool(self.until and not seconds),
                        pending=self.pending)

    def reset(self):
        with self.lock:
            self.failed = 0
            self.until = 0
            self.generation += 1

    @contextmanager
    def monitor(self, origin):
        ocs = origin == "OCS"
        with self.lock:
            generation = self.generation
            if ocs:
                seconds = self._remaining()
                if seconds:
                    raise Problem(f"模型接口连续失败，{seconds} 秒后自动恢复。仍可查询缓存。")
                if self.until and self.pending:
                    raise Problem("正在用首个请求确认模型恢复，请稍后重试。")
                if not self.until and self.failed + self.pending >= self.limit:
                    raise Problem("已有请求等待模型返回，请稍后重试。")
                self.pending += 1
        failed = False
        try:
            yield
        except ApiFailure:
            failed = True
            raise
        finally:
            with self.lock:
                if ocs:
                    self.pending -= 1
                if generation == self.generation:
                    if not failed:
                        self.failed = 0
                        self.until = 0
                    elif ocs:
                        self.failed = min(self.limit,self.failed+1)
                        if self.failed >= self.limit:
                            self.until = time.monotonic()+self.cooldown

GUARD = FailureGuard()

class ModelRequest:
    """With a fallback, use at most two completions and count one guard outcome."""
    def __init__(self, cfg, origin):
        self.cfg, self.origin = cfg, origin
        self.retries = 0
        self.model = cfg["model"]
        self.fallback_reason = self.raw = ""
        self.tokens = 0

    def _ask(self,messages,q,note=""):
        raw,used = call(dict(self.cfg,model=self.model),messages)
        self.tokens += used
        self.raw += ("\n" if self.raw else "")+note+raw
        selected = []
        try:
            answer = clean_answer(raw,q,selected)
        except IncompleteMultiple:
            raise
        except Problem as exc:
            raise ResponseProblem(str(exc)) from exc
        return answer,"".join(selected)

    def _primary(self,messages,q,note=""):
        try:
            return self._ask(messages,q,note)
        except ApiTimeout:
            if self.retries:
                raise
            self.retries += 1
            time.sleep(0.5)
            return self._ask(messages,q,note)

    def run(self,messages,q):
        fallback = self.cfg.get("fallback","").strip()
        with GUARD.monitor(self.origin):
            if fallback and fallback.casefold()!=self.model.casefold():
                try:
                    return self._ask(messages,q)
                except AccountFailure:
                    raise
                except (ApiFailure,ResponseProblem,IncompleteMultiple) as exc:
                    self.fallback_reason = self.model+" · "+str(exc)
                    if isinstance(exc,ApiTimeout):
                        self.retries = 1
                        time.sleep(0.5)
                self.model = fallback
                # Give the alternate model the original prompt without anchoring
                # it to the previous model's rejected answer.
                return self._ask(messages,q,"备用模型回答：")
            try:
                return self._primary(messages,q)
            except IncompleteMultiple:
                review = messages+[dict(role="assistant",content=self.raw),dict(role="user",content=
                    "请独立复核这道多选题的所有选项，尤其检查遗漏的正确项。仅按原编号输出，用 # 分隔。若只确定一项，不要编造其他项。")]
                return self._primary(review,q,"复核结果：")

def now():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")

@contextmanager
def db():
    con = sqlite3.connect(DATA / "library.sqlite3", timeout=8)
    con.row_factory = sqlite3.Row
    try:
        with con:
            yield con
    finally:
        con.close()

def init():
    DATA.mkdir(parents=True,exist_ok=True)
    with db() as c:
        c.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS config (id TEXT PRIMARY KEY, val TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS bank (
            id INTEGER PRIMARY KEY, title TEXT, options TEXT, type TEXT, answer TEXT,
            verified INTEGER, model TEXT, updated TEXT, UNIQUE(title,options,type));
        CREATE INDEX IF NOT EXISTS changed ON bank(updated DESC);
        CREATE TABLE IF NOT EXISTS logs (
            id INTEGER PRIMARY KEY, title TEXT, options TEXT, type TEXT, answer TEXT,
            source TEXT, origin TEXT, model TEXT, tokens INTEGER, ms INTEGER, created TEXT);
        CREATE INDEX IF NOT EXISTS logged ON logs(created);
        """)
        c.execute("INSERT OR IGNORE INTO config VALUES ('token', ?)",(secrets.token_urlsafe(32),))
        if "raw_answer" not in {r[1] for r in c.execute("PRAGMA table_info(logs)")}:
            c.execute("ALTER TABLE logs ADD COLUMN raw_answer TEXT NOT NULL DEFAULT ''")
        if "choice_labels" not in {r[1] for r in c.execute("PRAGMA table_info(bank)")}:
            c.execute("ALTER TABLE bank ADD COLUMN choice_labels TEXT NOT NULL DEFAULT ''")
        if "choice_labels" not in {r[1] for r in c.execute("PRAGMA table_info(logs)")}:
            c.execute("ALTER TABLE logs ADD COLUMN choice_labels TEXT NOT NULL DEFAULT ''")
        if "retries" not in {r[1] for r in c.execute("PRAGMA table_info(logs)")}:
            c.execute("ALTER TABLE logs ADD COLUMN retries INTEGER NOT NULL DEFAULT 0")
        if "fallback_reason" not in {r[1] for r in c.execute("PRAGMA table_info(logs)")}:
            c.execute("ALTER TABLE logs ADD COLUMN fallback_reason TEXT NOT NULL DEFAULT ''")

def config(c):
    row = c.execute("SELECT val FROM config WHERE id='model'").fetchone()
    return {**DEFAULTS, **(json.loads(row[0]) if row else {})}

def token(c):
    return c.execute("SELECT val FROM config WHERE id='token'").fetchone()[0]

def wrapper(key):
    data = {s:"$"+"{"+s+"}" for s in ("title","options","type")}
    data.update(token=key,images={"handler":"return (env) => env.images || []"})
    return [dict(name="知页 AI 题库 1.7",homepage=BASE+"/",url=BASE+"/query",method="post",
        type="GM_xmlhttpRequest",contentType="json",headers={"Content-Type":"application/json"},data=data,
        handler=(ROOT/"ocs-handler.js").read_text(encoding="utf-8"))]

def stats(c):
    cfg = config(c)
    cfg["hasKey"] = bool(cfg.pop("secret", ""))
    count, verified = c.execute("SELECT count(*),coalesce(sum(verified),0) FROM bank").fetchone()
    row = c.execute("""SELECT count(*) as total, count(case when source='cache' then 1 end) hits,
          count(case when source='ai' then 1 end) generated,coalesce(sum(tokens),0) tokens
          FROM logs WHERE created>=?""",(now()[:10],)).fetchone()
    recent = [dict(x) for x in c.execute("SELECT id,substr(title,1,140) title,source,created,ms FROM logs ORDER BY id DESC LIMIT 6")]
    return dict(config=cfg, count=count, verified=verified, recent=recent, today=dict(row), base=BASE, guard=GUARD.status(),
        connected=c.execute("SELECT max(created) FROM logs WHERE origin='OCS'").fetchone()[0])

def query(p,origin):
    q = question(p)
    # Explicit single-question repair through OCS online search. Never calls the model.
    if origin=="OCS" and q["type"]=="other" and q["title"].startswith(("知页补填：","知页补填:")):
        title=q["title"][5:].strip()
        with db() as c:
            row=c.execute("SELECT answer,verified FROM bank WHERE type='completion' AND title=? AND options=''",(title,)).fetchone()
        if not row:
            return dict(code=0,data=dict(answer="本地未找到这道填空题，请核对完整题干。未调用模型。",tags=[]))
        return dict(code=1,data=dict(question=title,type="completion",answer=row["answer"],source="cache",
            tags=["本地补填"],ai=not bool(row["verified"]),tokens=0,ms=0,saved=True))
    images = p.get("images") or []
    start = time.monotonic()
    key = (q["title"],q["options"],q["type"])
    with LOCKS[hash(key)%len(LOCKS)]:
        with db() as c:
            cfg = config(c)
            row = None if images else c.execute("SELECT * FROM bank WHERE title=? AND options=? AND type=?",key).fetchone()
        source, model, tokens, verified, saved = "error", "", 0, False, False
        raw = ""
        labels = ""
        model_request = ModelRequest(cfg,origin)
        try:
            # Old AI results for separate label lines were calculated from an
            # incorrect option map. Keep them intact until a recheck succeeds.
            if row and not row["verified"]:
                if q["type"] in ("single","multiple") and not row["choice_labels"] and split_rows(q):
                    row = None
                elif q["type"]=="multiple" and q["options"] and not row["choice_labels"] and "#" not in row["answer"]:
                    row = None
            if row and not p.get("refresh") and (row["verified"] or cfg["cache"]):
                answer,source,model,verified,saved = row["answer"],"cache",row["model"],bool(row["verified"]),True
                labels = row["choice_labels"]
            else:
                if not cfg["model"]:
                    raise Problem("尚未设置模型，请先到后台保存模型设置。")
                model = cfg["model"]
                messages = prepare(q,images,cfg)
                if not SLOTS.acquire(timeout=2):
                    raise Problem("并发请求较多，请稍后重试。")
                try:
                    answer,labels = model_request.run(messages,q)
                finally:
                    SLOTS.release()
                    model,raw,tokens = model_request.model,model_request.raw,model_request.tokens
                source = "ai"
                if cfg["cache"] and not images:
                    with db() as c:
                        saved = c.execute("""INSERT INTO bank(title,options,type,answer,verified,model,updated,choice_labels)
                          VALUES(?,?,?,?,0,?,?,?) ON CONFLICT(title,options,type) DO UPDATE SET
                          answer=excluded.answer,model=excluded.model,updated=excluded.updated,choice_labels=excluded.choice_labels
                          WHERE bank.verified=0""",(*key,answer,model,now(),labels)).rowcount>0
        except Problem as e:
            answer = str(e)
        ms = round((time.monotonic()-start)*1000)
        with db() as c:
            c.execute("""INSERT INTO logs(title,options,type,answer,source,origin,model,tokens,ms,created,raw_answer,choice_labels,retries,fallback_reason)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",(*key,answer,source,origin,model,tokens,ms,now(),raw,labels,model_request.retries,model_request.fallback_reason))
        label = "人工核验" if verified else ("题库缓存" if source=="cache" else "AI 生成")
        if origin=="OCS" and source!="error":
            answer = ocs_answer(answer,q,labels)
        return dict(code=int(source!="error"),data=dict(question=q["title"],type=q["type"],answer=answer,source=source,
            ai=not verified and source!="error",tags=[label] if source!="error" else [],ms=ms,model=model,tokens=tokens,saved=saved,choice_labels=labels,retries=model_request.retries,
            fallback_reason=model_request.fallback_reason))

def listing(c,p,table):
    term = field(p,"term",256)
    where,vals = ["(instr(lower(title),lower(?)) OR instr(lower(answer),lower(?)))"], [term,term]
    if p.get("type"):
        where.append("type=?")
        vals.append(field(p,"type",32))
    if p.get("filter"):
        where.append("verified=?" if table=="bank" else "source=?")
        vals.append(field(p,"filter",16))
    if p.get("id"):
        where.append("id=?")
        vals.append(int(p["id"]))
    sql = " FROM "+table+" WHERE "+" AND ".join(where)
    count = c.execute("SELECT count(*)"+sql,vals).fetchone()[0]
    page = max(1,min(int(p.get("page",1)),(count+11)//12))
    order = " ORDER BY updated DESC,id DESC" if table=="bank" else " ORDER BY id DESC"
    items = [dict(r) for r in c.execute("SELECT *"+sql+order+" LIMIT 12 OFFSET ?",(*vals,(page-1)*12))]
    if table=="logs":
        for item in items:
            if item["choice_labels"]:
                try:
                    item["parsed_choices"] = split_rows(item)
                except Problem:
                    pass
    return dict(count=count,page=page,items=items)

def put_item(c,p,importing=False):
    if not isinstance(p,dict):
        raise Problem("题目格式不正确。")
    q = question(p)
    args = (q["title"],q["options"],q["type"],field(p,"answer",required=True))
    if importing:
        return c.execute("""INSERT OR IGNORE INTO bank(title,options,type,answer,verified,model,updated)
               VALUES(?,?,?,?,?,?,?)""",(*args,int(p.get("verified") in (1,True)),field(p,"model",256),now())).rowcount
    try:
        if p.get("id"):
            if not c.execute("""UPDATE bank SET title=?,options=?,type=?,answer=?,verified=1,model='',choice_labels='',updated=?
                  WHERE id=?""",(*args,now(),int(p["id"]))).rowcount:
                raise Problem("题目不存在，请刷新。")
        else:
            c.execute("INSERT INTO bank(title,options,type,answer,verified,model,updated) VALUES(?,?,?,?,1,'',?)",(*args,now()))
    except sqlite3.IntegrityError:
        raise Problem("同一题目、题型和选项已存在，请在题库中编辑。")
    return {"ok":True}

def api(action,p):
    if action=="resume":
        GUARD.reset()
        return GUARD.status()
    if action=="ask":
        return query(p,"后台")
    with db() as c:
        if action=="state":
            return stats(c)
        if action=="ocs":
            return wrapper(token(c))
        if action=="rotate":
            c.execute("UPDATE config SET val=? WHERE id='token'",(secrets.token_urlsafe(32),))
            return wrapper(token(c))
        if action in ("save","test","models"):
            cfg = settings(p,config(c),action)
            if action=="save":
                c.execute("INSERT OR REPLACE INTO config VALUES('model',?)",(json.dumps(cfg),))
                return {"ok":True}
            if action=="test":
                start = time.monotonic()
                call(cfg,[dict(role="user",content="请只回答 OK")])
                return {"ms":round((time.monotonic()-start)*1000)}
            return {"models":call(cfg)}
        if action in ("bank","logs"):
            return listing(c,p,action)
        if action=="item":
            return put_item(c,p)
        if action=="delete":
            c.execute("DELETE FROM bank WHERE id=?",(int(p["id"]),))
            return {"ok":True}
        if action=="clear":
            c.execute("DELETE FROM logs")
            return {"ok":True}
        if action=="export":
            return [dict(r) for r in c.execute("SELECT title,options,type,answer,verified,model FROM bank ORDER BY id")]
        if action=="import":
            rows = p.get("items")
            if not isinstance(rows,list) or len(rows)>50000:
                raise Problem("请导入 JSON 数组，每次最多 50000 题。")
            total = 0
            for i,row in enumerate(rows,1):
                try:
                    total += put_item(c,row,True)
                except Problem as e:
                    raise Problem(f"第 {i} 题有误，已撤销本次导入。{e}")
            return {"added":total,"skipped":len(rows)-total}
    raise Problem("未知操作。")

class Handler(BaseHTTPRequestHandler):
    server_version = "Zhiye/1"
    def log_message(self,*args):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(30)

    def reply(self,obj,status=200,mime="application/json; charset=utf-8"):
        data = obj if isinstance(obj,bytes) else encode(obj)
        self.send_response(status)
        self.send_header("Content-Type",mime)
        self.send_header("Content-Length",str(len(data)))
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Referrer-Policy","no-referrer")
        self.send_header("Content-Security-Policy","default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; img-src 'self' data:")
        self.end_headers()
        self.wfile.write(data)

    def valid(self):
        return self.headers.get("Host")==BASE[7:]

    def do_GET(self):
        if not self.valid():
            return self.reply({},403)
        name = self.path.split("?")[0]
        if name=="/health":
            return self.reply({"app":"zhiye","ok":True,"version":"1.7"})
        files = {"/":("index.html","text/html"),"/app.js":("app.js","text/javascript"),
                 "/style.css":("style.css","text/css"),"/logo.svg":("logo.svg","image/svg+xml")}
        if name not in files:
            return self.reply({},404)
        file,mime = files[name]
        body = (ROOT/"web"/file).read_bytes()
        if name=="/":
            body = body.replace(b"__SESSION__",ADMIN.encode())
        self.reply(body,200,mime+"; charset=utf-8")

    def do_POST(self):
        isocs = self.path=="/query"
        try:
            if not self.valid():
                return self.reply({},403)
            if not isocs and (not self.path.startswith("/api/") or self.headers.get("X-Session")!=ADMIN
                    or self.headers.get("Origin",BASE)!=BASE):
                return self.reply({"error":"会话失效，请刷新管理页面。"},403)
            if self.headers.get_content_type()!="application/json":
                raise Problem("请求须使用 application/json。")
            size = int(self.headers.get("Content-Length","0"))
            if not 0<size<=12*1024*1024:
                raise Problem("请求为空或超过 12 MB。")
            p = json.loads(self.rfile.read(size).decode("utf-8-sig"))
            if not isinstance(p,dict):
                raise Problem("需要 JSON 对象。")
            if isocs:
                with db() as c:
                    if not secrets.compare_digest(str(p.get("token","")).encode(),token(c).encode()):
                        raise Problem("OCS 令牌无效，请从后台重新复制配置。")
                p.pop("refresh",None)
                return self.reply(query(p,"OCS"))
            if self.path=="/api/stop":
                self.reply({"ok":True})
                self.server.shutdown()
                return
            self.reply(api(self.path[5:],p))
        except (ConnectionError,TimeoutError):
            return
        except Exception as e:
            if isinstance(e,Problem):
                msg = str(e)
            elif isinstance(e,(ValueError,KeyError,TypeError)):
                msg = "数据格式有误，请检查输入。"
            else:
                traceback.print_exc()
                msg = "服务异常，请查看启动窗口。"
            if isocs:
                self.reply({"code":0,"data":{"answer":msg,"tags":[]}})
            else:
                self.reply({"error":msg},400)

class LocalServer(ThreadingHTTPServer):
    allow_reuse_address = False
    def server_bind(self):
        if hasattr(socket,"SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET,socket.SO_EXCLUSIVEADDRUSE,1)
        super().server_bind()

if __name__=="__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-browser",action="store_true")
    parser.add_argument("--port",type=int,default=18765)
    parser.add_argument("--data",type=Path,default=DATA)
    args = parser.parse_args()
    BASE = "http://127.0.0.1:"+str(args.port)
    DATA = args.data
    try:
        server = LocalServer(("127.0.0.1",args.port),Handler)
    except OSError:
        from urllib.request import urlopen
        try:
            with urlopen(BASE+"/health",timeout=2) as r:
                if json.loads(r.read(1024)).get("app")=="zhiye":
                    if not args.no_browser:
                        webbrowser.open(BASE)
                    sys.exit(0)
        except Exception:
            pass
        sys.exit(f"端口 {args.port} 被占用，请关闭占用程序或使用 --port 指定其他端口。")
    init()
    print(f"\n  知页 AI 题库已启动    {BASE}\n\n  浏览器未打开时，请复制上方网址。使用期间保持此窗口运行。\n  按 Ctrl+C 停止服务。\n",flush=True)
    if not args.no_browser:
        webbrowser.open(BASE)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
