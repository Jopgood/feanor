import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { migrate, plan } from "../migrate.ts";

const put = (root: string, files: Record<string, string>) => {
	for (const [p, c] of Object.entries(files)) {
		mkdirSync(dirname(join(root, p)), { recursive: true });
		writeFileSync(join(root, p), c);
	}
};
function setup() {
	const tmp = mkdtempSync(join(tmpdir(), "migrate-"));
	const feanor = join(tmp, "feanor"), repo = join(tmp, "repo");
	put(feanor, {
		".factory/factory.yaml": "name: Feanor\n",
		".factory/stages/spec.md": "spec",
		".factory/stages/implement.md": "implement",
		".factory/skills/a/SKILL.md": "a",
		".factory/templates/factory-caller.yml": "caller @v1\n",
	});
	put(repo, {
		".factory/factory.yaml": "name: Marky\nalias: marky\n",
		".factory/stages/spec.md": "spec",
		".factory/stages/implement.md": "implement, edited",
		".factory/skills/a/SKILL.md": "a",
		".factory/skills/mine/SKILL.md": "mine",
		".github/workflows/factory.yml": "old copy",
	});
	return { feanor, repo };
}

test("plan sorts files into identical, changed and extra, and ignores factory.yaml", () => {
	const { feanor, repo } = setup();
	assert.deepEqual(plan(repo, feanor), {
		delete: ["skills/a/SKILL.md", "stages/spec.md"],
		changed: ["stages/implement.md"],
		extra: ["skills/mine/SKILL.md"],
	});
});

test("migrate deletes identical files, keeps changed and extra, and leaves factory.yaml alone", () => {
	const { feanor, repo } = setup();
	const r = migrate(repo, feanor);
	assert.equal(existsSync(join(repo, ".factory/stages/spec.md")), false);
	assert.equal(existsSync(join(repo, ".factory/skills/a")), false, "emptied directories go too");
	assert.equal(readFileSync(join(repo, ".factory/stages/implement.md"), "utf8"), "implement, edited");
	assert.equal(readFileSync(join(repo, ".factory/skills/mine/SKILL.md"), "utf8"), "mine");
	assert.equal(readFileSync(join(repo, ".factory/factory.yaml"), "utf8"), "name: Marky\nalias: marky\n");
	assert.equal(readFileSync(join(repo, ".github/workflows/factory.yml"), "utf8"), "caller @v1\n");
	assert.equal(r.warnings.length, 1);
	assert.match(r.warnings[0] ?? "", /stages\/implement\.md/);
});

test("running migrate twice deletes nothing the second time", () => {
	const { feanor, repo } = setup();
	migrate(repo, feanor);
	const again = migrate(repo, feanor);
	assert.deepEqual(again.delete, []);
	assert.equal(again.warnings.length, 1);
});
