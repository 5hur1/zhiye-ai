"""Offline regression tests using synthetic questions and isolated SQLite storage."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import engine
import server


class ZhiyeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for name, value in (
            ("DATA", Path(tmp.name)),
            ("BASE", "http://127.0.0.1:18765"),
            ("GUARD", server.FailureGuard()),
        ):
            override = patch.object(server, name, value, create=True)
            override.start()
            self.addCleanup(override.stop)
        model = patch.object(server, "call", side_effect=AssertionError("Unexpected request"))
        self.model = model.start()
        self.addCleanup(model.stop)
        server.init()
        server.api("save", dict(url="http://127.0.0.1:11434/v1", model="primary",
                                fallback="secondary", cache=True))
        self.q = dict(title="Which numbers are even?", type="multiple",
                      options="A\n1\nB\n2\nC\n3\nD\n4")

    def test_separate_labels_and_option_text(self):
        message = engine.prepare(self.q, [], {})[1]["content"]
        self.assertEqual(json.loads(message)["options"], dict(A="1", B="2", C="3", D="4"))
        self.assertEqual(engine.clean_answer("B#D", self.q), "2#4")

    def test_judgement_follows_displayed_order(self):
        q = dict(type="judgement", options="A.\n错\nB.\n对")
        self.assertEqual(engine.clean_answer("A", q), "错误")
        self.assertEqual(engine.clean_answer("B", q), "正确")
        with self.assertRaises(engine.Problem):
            engine.clean_answer("A. 对", q)

    def test_fallback_then_cache(self):
        self.model.side_effect = [("B", 3), ("B#D", 5)]
        result = server.query(self.q, "OCS")["data"]
        self.assertEqual(result["choice_labels"], "BD")
        self.assertEqual(result["tokens"], 8)
        self.assertEqual(result["model"], "secondary")
        self.assertEqual(server.query(self.q, "OCS")["data"]["source"], "cache")
        self.assertEqual([a.args[0]["model"] for a in self.model.call_args_list],
                         ["primary", "secondary"])

    def test_invalid_answers_not_cached(self):
        self.model.side_effect = None
        self.model.return_value = ("UNKNOWN", 1)
        for _ in range(3):
            self.assertEqual(server.query(self.q, "OCS")["code"], 0)
        self.assertEqual(server.GUARD.status()["failures"], 0)
        self.assertEqual(server.api("export", {}), [])

    def test_account_error_does_not_retry(self):
        self.model.side_effect = engine.AccountFailure("Authentication failed")
        self.assertEqual(server.query(self.q, "OCS")["code"], 0)
        self.assertEqual(self.model.call_count, 1)

    def test_timeout_switches_only_once(self):
        self.model.side_effect = [engine.ApiTimeout(), ("B#D", 1)]
        with patch.object(server.time, "sleep"):
            result = server.query(self.q, "OCS")["data"]
        self.assertEqual(result["model"], "secondary")
        self.assertEqual(result["retries"], 1)
        self.assertEqual(self.model.call_count, 2)

    def test_manual_answer_and_private_config(self):
        server.api("item", dict(self.q, answer="2#4"))
        self.assertEqual(server.query(self.q, "后台")["data"]["answer"], "2#4")
        self.assertNotIn("secret", server.api("state", {})["config"])
        wrapper = server.api("ocs", {})[0]
        self.assertNotIn("secret", wrapper["data"])
        self.assertNotIn(wrapper["data"]["token"], json.dumps(server.api("export", {})))
        self.model.assert_not_called()

    def test_guard_recovers_on_next_request(self):
        guard = server.GUARD
        with patch.object(server.time, "monotonic", return_value=1) as clock:
            for _ in range(guard.limit):
                with self.assertRaises(engine.ApiFailure), guard.monitor("OCS"):
                    raise engine.ApiFailure()
            self.assertTrue(guard.status()["paused"])
            clock.return_value += guard.cooldown + 1
            with guard.monitor("OCS"):
                pass
            self.assertEqual(guard.status()["failures"], 0)


if __name__ == "__main__":
    unittest.main()
