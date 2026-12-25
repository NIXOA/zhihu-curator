from fastapi.testclient import TestClient

from app.main import create_app


def test_score_batch_and_cache_hit(tmp_path):
    app = create_app(data_dir=tmp_path)
    token = app.state.runtime.config.token
    headers = {"Authorization": f"Bearer {token}"}

    with TestClient(app) as client:
        # Health works without auth
        h = client.get("/v1/health")
        assert h.status_code == 200
        assert h.json()["status"] == "ok"

        # Unauthorized score rejected
        unauth = client.post("/v1/score", json={"items": []})
        assert unauth.status_code == 401

        # Sync multi-center interest profile
        ps = client.post(
            "/v1/profile/sync",
            headers=headers,
            json={
                "collections": [
                    {
                        "title": "系统架构",
                        "items": [
                            {"title": "分布式一致性 Raft 协议工程实现详解"},
                            {"title": "端侧大模型 ONNX INT8 量化推理优化"},
                            {"title": "Rust 异步运行时 Tokio 内存调度分析"},
                            {"title": "高并发微服务熔断与限流实战"},
                        ],
                    }
                ],
                "votes": [
                    {"title": "Linux 内核网络栈零拷贝原理"},
                    {"title": "SQLite WAL 模式并发性能基准测试"},
                ],
                "followees": [
                    {"authorId": "wl_1", "urlToken": "wl-1", "name": "架构师老王"}
                ],
            },
        )
        assert ps.status_code == 200
        assert ps.json()["centroidCount"] >= 1
        assert ps.json()["whitelistCount"] == 1

        # Batch score: relevant human technical answer vs obvious AI slop
        payload = {
            "deviceId": "mac-1",
            "pageContext": "feed",
            "items": [
                {
                    "uid": "answer_real",
                    "title": "端侧大模型 ONNX 量化推理优化实测",
                    "excerpt": "讲真，我去年在我们团队压测 ONNX INT8 量化模型，实测延迟降了 60%，踩过不少坑。",
                    "authorId": "wl_1",
                    "authorName": "架构师老王",
                    "updatedTime": 1797000000,
                    "voteupCount": 320,
                    "commentCount": 42,
                },
                {
                    "uid": "answer_slop",
                    "title": "如何看待人工智能的发展？",
                    "excerpt": "### 总结\n**值得注意的是**，随着科技的飞速发展，**总而言之**，这是一把双刃剑。首先，其次，综上所述。",
                    "authorId": "bot_1",
                    "authorName": "AI起号机",
                    "updatedTime": 1797000000,
                    "voteupCount": 12,
                    "commentCount": 1,
                },
            ],
        }
        r1 = client.post("/v1/score", headers=headers, json=payload)
        assert r1.status_code == 200
        body = r1.json()
        assert body["latencyMs"] < 500
        res_map = {r["uid"]: r for r in body["results"]}
        assert res_map["answer_real"]["isAiGeneratedSlop"] is False
        assert res_map["answer_slop"]["isAiGeneratedSlop"] is True
        assert res_map["answer_real"]["relevanceScore"] > res_map["answer_slop"]["relevanceScore"]

        # Second call hits SQLite cache
        r2 = client.post("/v1/score", headers=headers, json=payload)
        assert r2.status_code == 200
        assert all(r["source"] == "cache" for r in r2.json()["results"])
