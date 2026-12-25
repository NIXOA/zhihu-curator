from fastapi.testclient import TestClient

from app.main import create_app


def test_multi_device_sync_mark_unmark_and_auto_ban_ai(tmp_path):
    app = create_app(data_dir=tmp_path)
    token = app.state.runtime.config.token
    headers = {"Authorization": f"Bearer {token}"}

    with TestClient(app) as client:
        # Device A marks 2 AI answers from the same author -> triggers auto_banned_ai
        r1 = client.post(
            "/v1/feedback",
            headers=headers,
            json={
                "deviceId": "mac-office",
                "action": "mark_ai",
                "item": {"uid": "answer_101", "title": "水贴1", "excerpt": "总而言之"},
                "author": {"authorId": "spam_bot", "name": "水贴机器人"},
            },
        )
        assert r1.status_code == 200
        assert r1.json()["authorStrike"] == {"ad": 0, "ai": 1, "status": "normal"}

        r2 = client.post(
            "/v1/feedback",
            headers=headers,
            json={
                "deviceId": "mac-office",
                "action": "mark_ai",
                "item": {"uid": "answer_102", "title": "水贴2", "excerpt": "综上所述"},
                "author": {"authorId": "spam_bot", "name": "水贴机器人"},
            },
        )
        assert r2.status_code == 200
        assert r2.json()["authorStrike"] == {"ad": 0, "ai": 2, "status": "auto_banned_ai"}
        ver_after_ban = r2.json()["syncVersion"]

        # Device B pulls incremental state from since=0
        sync_b = client.get("/v1/sync/state?since=0", headers=headers)
        assert sync_b.status_code == 200
        sb = sync_b.json()
        assert sb["syncVersion"] == ver_after_ban
        assert {m["uid"] for m in sb["aiMarked"]} == {"answer_101", "answer_102"}
        assert sb["authors"][0]["status"] == "auto_banned_ai"

        # Device A undoes answer_102 -> soft-delete tombstone + rollback auto_banned_ai -> normal
        r3 = client.post(
            "/v1/feedback",
            headers=headers,
            json={
                "deviceId": "mac-office",
                "action": "unmark_ai",
                "item": {"uid": "answer_102"},
                "author": {"authorId": "spam_bot"},
                "rollbackStrike": True,
            },
        )
        assert r3.status_code == 200
        assert r3.json()["authorStrike"] == {"ad": 0, "ai": 1, "status": "normal"}

        # Device B pulls delta since ver_after_ban
        delta = client.get(f"/v1/sync/state?since={ver_after_ban}", headers=headers).json()
        assert len(delta["aiMarked"]) == 1
        assert delta["aiMarked"][0]["uid"] == "answer_102"
        assert delta["aiMarked"][0]["deletedAt"] is not None
        assert delta["authors"][0]["status"] == "normal"
