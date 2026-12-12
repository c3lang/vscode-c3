// Unit tests for ManagedTool. Run with `npm run test:unit`: bundled with the
// `vscode` module replaced by ./vscode-stub.js, then run by mocha in plain Node.
import assert from "assert";
import fs from "fs";
import os from "os";
import path from "path";
import vscode from "vscode";
import { ManagedTool, Source } from "../../tools";

const stub = vscode.__test;
const RELEASE_API = "https://api.test/releases/latest";
const ASSET_URL = "https://download.test/tool-bin";

let root, storage, pathDir, state, context, latest, fetched;

// A script that answers --version like the real tools do.
function fakeBinary(file, version) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, `#!/bin/sh\necho "tool ${version}"\n`, { mode: 0o755 });
	return file;
}

function memento() {
	const data = new Map();
	return {
		get: (key) => data.get(key),
		update: async (key, value) => {
			if (value === undefined) data.delete(key);
			else data.set(key, value);
		},
		keys: () => [...data.keys()],
	};
}

function makeTool() {
	return new ManagedTool({
		name: "tool",
		section: "c3.tool",
		releaseApi: RELEASE_API,
		assetUrl: () => ASSET_URL,
		legacyInstallDirs: ["old_install"],
		obsoleteInstallDirs: ["replaced_install"],
		legacyStatePrefix: "oldtool",
	});
}

// Installs a managed copy reporting `version`, as a previous install would have.
async function installManaged(tool, version) {
	latest = version;
	return tool.install(context);
}

const infoPrompts = () => stub.messages.filter((m) => m.kind === "info");

suite("ManagedTool", function () {
	if (process.platform === "win32") return; // the fake binaries are shell scripts

	let savedPath;

	setup(() => {
		stub.reset();
		root = fs.mkdtempSync(path.join(os.tmpdir(), "c3-tools-"));
		storage = path.join(root, "storage");
		pathDir = path.join(root, "bin");
		fs.mkdirSync(storage);
		fs.mkdirSync(pathDir);
		savedPath = process.env.PATH;
		process.env.PATH = pathDir;
		state = memento();
		context = { globalState: state, globalStorageUri: vscode.Uri.file(storage) };
		latest = "1.0.0";
		fetched = [];
		globalThis.fetch = async (url) => {
			fetched.push(url);
			if (url === RELEASE_API) {
				return Response.json({
					tag_name: `v${latest}`,
					assets: [{ name: "tool-bin", browser_download_url: ASSET_URL }],
				});
			}
			if (url === ASSET_URL) return new Response(`#!/bin/sh\necho "tool ${latest}"\n`);
			return new Response("", { status: 404 });
		};
	});

	teardown(() => {
		process.env.PATH = savedPath;
		fs.rmSync(root, { recursive: true, force: true });
	});

	suite("resolve", () => {
		test("custom path wins over PATH and the managed install", async () => {
			const tool = makeTool();
			await installManaged(tool, "1.0.0");
			fakeBinary(path.join(pathDir, "tool"), "1.0.0");
			stub.settings.set("c3.tool.path", "/custom/tool");
			assert.deepEqual(tool.resolve(context), { path: "/custom/tool", source: Source.CUSTOM });
		});

		test("PATH wins over the managed install", async () => {
			const tool = makeTool();
			await installManaged(tool, "1.0.0");
			const onPath = fakeBinary(path.join(pathDir, "tool"), "1.0.0");
			assert.deepEqual(tool.resolve(context), { path: onPath, source: Source.PATH });
		});

		test("managed install when nothing else is set", async () => {
			const tool = makeTool();
			const installed = await installManaged(tool, "1.0.0");
			assert.deepEqual(tool.resolve(context), { path: installed, source: Source.MANAGED });
		});

		test("null when there is nothing", () => {
			assert.equal(makeTool().resolve(context), null);
		});
	});

	suite("checkForUpdate", () => {
		const neverApply = async () => assert.fail("must not install");

		test("never offers an update for a custom path", async () => {
			const tool = makeTool();
			const custom = fakeBinary(path.join(root, "custom", "tool"), "0.9.0");
			stub.settings.set("c3.tool.path", custom);
			latest = "1.0.0";

			const result = await tool.checkForUpdate(context, neverApply);

			assert.equal(result.state, "custom");
			assert.equal(infoPrompts().length, 0);
			assert.deepEqual(fetched, []);
		});

		test("never offers an update for a binary on PATH", async () => {
			const tool = makeTool();
			fakeBinary(path.join(pathDir, "tool"), "0.9.0");

			const result = await tool.checkForUpdate(context, neverApply);

			assert.equal(result.state, "path");
			assert.equal(infoPrompts().length, 0);
		});

		test("reports a missing tool", async () => {
			assert.equal((await makeTool().checkForUpdate(context, neverApply)).state, "missing");
		});

		test("current managed install: no prompt", async () => {
			const tool = makeTool();
			await installManaged(tool, "1.0.0");

			const result = await tool.checkForUpdate(context, neverApply);

			assert.equal(result.state, "current");
			assert.equal(infoPrompts().length, 0);
		});

		test("an accepted update is not offered again", async () => {
			const tool = makeTool();
			await installManaged(tool, "1.0.0");
			latest = "1.1.0";
			stub.answer("Install");

			const first = await tool.checkForUpdate(context, async (release) => Boolean(await tool.install(context, release)));
			assert.equal(first.state, "updated");
			assert.equal(infoPrompts().length, 1);
			assert.match(infoPrompts()[0].text, /New version of tool available: 1\.1\.0/);

			const second = await tool.checkForUpdate(context, neverApply);
			assert.equal(second.state, "current");
			assert.equal(infoPrompts().length, 1);
		});

		test("an ignored update is reported as available", async () => {
			const tool = makeTool();
			await installManaged(tool, "1.0.0");
			latest = "1.1.0";
			stub.answer("Ignore");

			const result = await tool.checkForUpdate(context, neverApply);

			assert.equal(result.state, "available");
			assert.equal(String(result.latest), "1.1.0");
		});

		test("an unrunnable managed binary is reported with the binary and the error", async () => {
			const tool = makeTool();
			const installed = await installManaged(tool, "1.0.0");
			fs.chmodSync(installed, 0o644);

			const result = await tool.checkForUpdate(context, neverApply);

			assert.equal(result.state, "unknown");
			assert.equal(result.binary.path, installed);
			assert.ok(result.error);
		});
	});

	suite("install", () => {
		test("records the binary and release, and removes legacy directories", async () => {
			const tool = makeTool();
			fakeBinary(path.join(storage, "old_install", "tool"), "0.1.0");
			fakeBinary(path.join(storage, "replaced_install", "lsp"), "0.1.0");

			const installed = await installManaged(tool, "1.0.0");

			assert.ok(installed.startsWith(path.join(storage, "tool_install") + path.sep));
			assert.equal(state.get("tool.installedPath"), installed);
			assert.equal(state.get("tool.installedVersion"), "v1.0.0");
			assert.ok(!fs.existsSync(path.join(storage, "old_install")));
			assert.ok(!fs.existsSync(path.join(storage, "replaced_install")));
		});

		test("clearCustomPath hands over to the managed install", async () => {
			const tool = makeTool();
			const installed = await installManaged(tool, "1.0.0");
			stub.settings.set("c3.tool.path", "/custom/tool");

			await tool.clearCustomPath();

			assert.deepEqual(tool.resolve(context), { path: installed, source: Source.MANAGED });
		});
	});

	suite("migrate", () => {
		test("moves state keys from the legacy prefix", async () => {
			const tool = makeTool();
			const bin = fakeBinary(path.join(storage, "tool_install", "tool"), "1.0.0");
			await state.update("oldtool.installedPath", bin);
			await state.update("oldtool.verifiedFor", "stamp");

			await tool.migrate(context);

			assert.equal(state.get("tool.installedPath"), bin);
			assert.equal(state.get("tool.verifiedFor"), "stamp");
			assert.deepEqual(state.keys().filter((k) => k.startsWith("oldtool.")), []);
		});

		test("moves a managed binary out of a legacy install directory", async () => {
			const tool = makeTool();
			const old = fakeBinary(path.join(storage, "old_install", "tool"), "1.0.0");
			await state.update("tool.installedPath", old);

			await tool.migrate(context);

			const moved = path.join(storage, "tool_install", "tool");
			assert.equal(state.get("tool.installedPath"), moved);
			assert.ok(fs.existsSync(moved));
			assert.ok(!fs.existsSync(path.join(storage, "old_install")));
			assert.equal(tool.resolve(context).source, Source.MANAGED);
		});

		test("forgets a binary of the tool this one replaced", async () => {
			const tool = makeTool();
			await state.update("tool.installedPath", fakeBinary(path.join(storage, "replaced_install", "lsp"), "9.0.0"));
			await state.update("tool.installedVersion", "v9.0.0");

			await tool.migrate(context);

			assert.equal(state.get("tool.installedPath"), undefined);
			assert.equal(state.get("tool.installedVersion"), undefined);
			assert.equal(tool.resolve(context), null);
		});

		test("moves a managed path out of the user setting", async () => {
			const tool = makeTool();
			const bin = fakeBinary(path.join(storage, "tool_install", "tool"), "1.0.0");
			stub.settings.set("c3.tool.path", bin);

			await tool.migrate(context);

			assert.equal(stub.settings.get("c3.tool.path"), undefined);
			assert.deepEqual(tool.resolve(context), { path: bin, source: Source.MANAGED });
		});

		test("leaves a custom path outside storage alone", async () => {
			const tool = makeTool();
			stub.settings.set("c3.tool.path", "/custom/tool");

			await tool.migrate(context);

			assert.equal(stub.settings.get("c3.tool.path"), "/custom/tool");
		});
	});
});
