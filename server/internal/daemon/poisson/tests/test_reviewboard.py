"""Review Board comment, Ship It and review-list operations."""

import sys
from pathlib import Path
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from adapters import devops


class FakeReviewBoard:
    def __init__(self, username, password):
        self.username, self.password = username, password
        self.calls = []

    def get(self, path, **params):
        self.calls.append(("GET", path, None, params))
        if path.endswith("/reviews/"):
            return {"reviews": [
                {"id": 1, "ship_it": True, "public": True, "body_top": "looks good",
                 "timestamp": "2026-12-22T10:00:00Z", "links": {"user": {"title": "alice"}}},
            ]}
        if path.endswith("/replies/"):
            return {"replies": [
                {"id": 2, "body_top": "thanks", "timestamp": "2026-12-22T10:05:00Z",
                 "links": {"user": {"title": "bob"}}},
            ]}
        return {}

    def api(self, method, path, *, params=None, form=None):
        self.calls.append((method, path, form, params))
        if path.endswith("/review-requests/88/reviews/"):
            return {"review": {"id": 9, "public": True, "ship_it": bool(form.get("ship_it")),
                               "body_top": form.get("body_top", ""), "links": {"user": {"title": "alice"}}}}
        if path.endswith("/replies/"):
            return {"reply": {"id": 10, "body_top": form.get("body_top", ""), "links": {"user": {"title": "alice"}}}}
        return {}

    def state(self, rid):
        return {"ok": True, "review_id": rid, "status": "pending", "ship_it_by": ["alice"]}


class ReviewBoardActionsTest(unittest.TestCase):
    def test_list_reviews_reads_reviews_and_replies(self):
        fake = FakeReviewBoard("alice", "pw")
        with patch.object(devops, "ReviewBoardClient", return_value=fake):
            value = devops.list_reviews("alice", "pw", "88")
        self.assertTrue(value["ok"])
        self.assertEqual(value["count"], 1)
        self.assertEqual(value["reviews"][0]["user"], "alice")
        self.assertTrue(value["reviews"][0]["ship_it"])
        self.assertEqual(value["reviews"][0]["replies"][0]["body_top"], "thanks")
        self.assertEqual([c[1] for c in fake.calls], [
            "/review-requests/88/reviews/",
            "/review-requests/88/reviews/1/replies/",
        ])

    def test_add_comment_previews_then_posts_general_comment(self):
        fake = FakeReviewBoard("alice", "pw")
        with patch.object(devops, "ReviewBoardClient", return_value=fake):
            preview = devops.add_comment("alice", "pw", review_id="88", comment="hello")
            self.assertTrue(preview["preview"])
            self.assertEqual(fake.calls, [])
            posted = devops.add_comment("alice", "pw", review_id="88", comment="hello", confirm=True)
        self.assertFalse(posted["preview"])
        self.assertEqual(fake.calls[0][0], "POST")
        self.assertEqual(fake.calls[0][1], "/review-requests/88/reviews/")
        self.assertEqual(fake.calls[0][2]["body_top"], "hello")
        self.assertEqual(fake.calls[0][2]["public"], "1")

    def test_add_comment_replies_to_a_review(self):
        fake = FakeReviewBoard("alice", "pw")
        with patch.object(devops, "ReviewBoardClient", return_value=fake):
            posted = devops.add_comment("alice", "pw", review_id="88", comment="thanks",
                                        reply_to="1", confirm=True)
        self.assertEqual(posted["reply"]["body_top"], "thanks")
        self.assertEqual(fake.calls[0][0], "POST")
        self.assertEqual(fake.calls[0][1], "/review-requests/88/reviews/1/replies/")

    def test_ship_it_previews_then_posts_ship_it_review(self):
        fake = FakeReviewBoard("alice", "pw")
        with patch.object(devops, "ReviewBoardClient", return_value=fake):
            preview = devops.ship_it("alice", "pw", review_id="88", comment="LGTM")
            self.assertTrue(preview["preview"])
            self.assertEqual(fake.calls, [])
            shipped = devops.ship_it("alice", "pw", review_id="88", comment="LGTM", confirm=True)
        self.assertFalse(shipped["preview"])
        self.assertTrue(shipped["ship_it_by"])
        self.assertEqual(fake.calls[0][0], "POST")
        self.assertEqual(fake.calls[0][1], "/review-requests/88/reviews/")
        self.assertEqual(fake.calls[0][2]["ship_it"], "1")
        self.assertEqual(fake.calls[0][2]["body_top"], "LGTM")


if __name__ == "__main__":
    unittest.main()
