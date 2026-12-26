import { test } from "node:test";
import assert from "node:assert/strict";
import { isPublicDemo } from "../src/server/public-demo.ts";
import { apiRequestRefusal } from "../src/server/desktop-access.ts";

test("公开部署无法访问学习记录、密钥、模型、插件或跳过代理的文档接口", () => {
	for (const env of [{ VERCEL: "1" }, { VERCEL_ENV: "preview" }, { LH_PUBLIC_DEMO: "1" }]) {
		assert.equal(isPublicDemo(env), true);
		for (const endpoint of ["keys", "chats", "events", "chat", "huoran/learning", "plugins/example/documents/markdown"]) {
			for (const method of ["GET", "POST", "DELETE"]) {
				const req = new Request("http://localhost/api/" + endpoint, { method });
				assert.match(apiRequestRefusal(req, env)!, /公开示范课/);
				assert.equal(apiRequestRefusal(req, {}), undefined);
			}
		}
	}
});
