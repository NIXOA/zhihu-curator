from fastapi.testclient import TestClient

from app.main import create_app


def test_incremental_classifier_retrain_and_persistence(tmp_path):
    app = create_app(data_dir=tmp_path)
    token = app.state.runtime.config.token
    headers = {"Authorization": f"Bearer {token}"}

    with TestClient(app) as client:
        # Feed 4 positive AI slop samples + 4 negative real human samples
        for i in range(4):
            res = client.post(
                "/v1/feedback",
                headers=headers,
                json={
                    "deviceId": "dev-a",
                    "action": "mark_ai",
                    "item": {
                        "uid": f"ai_{i}",
                        "title": f"人工智能发展趋势分析 {i}",
                        "excerpt": f"值得注意的是，总而言之，综上所述，首先其次再次，多维度赋能底层逻辑 {i}。",
                    },
                    "author": {"authorId": f"bot_{i}", "name": f"AI号{i}"},
                },
            )
            assert res.status_code == 200

        for i in range(4):
            res = client.post(
                "/v1/feedback",
                headers=headers,
                json={
                    "deviceId": "dev-a",
                    "action": "positive",
                    "item": {
                        "uid": f"human_{i}",
                        "title": f"我司数据库线上故障复盘 {i}",
                        "excerpt": f"说实话，我去年亲身踩过这个坑，压测延迟 400ms 排查到凌晨三点，同事一起修好的 {i}。",
                    },
                },
            )
            assert res.status_code == 200

        rt = client.post("/v1/retrain", headers=headers)
        assert rt.status_code == 200
        data = rt.json()
        assert data["aiModelTrained"] is True
        assert data["aiSamples"] == 8
        assert data["durationMs"] < 2000
        assert (tmp_path / "classifiers.npz").exists()

    # Reload server from same data_dir and verify trained weights persist
    app2 = create_app(data_dir=tmp_path)
    with TestClient(app2) as client2:
        h = client2.get("/v1/health").json()
        assert h["aiModelTrained"] is True
