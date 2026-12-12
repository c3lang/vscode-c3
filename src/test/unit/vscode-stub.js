// Minimal stand-in for the `vscode` module, enough for src/tools.js. Bundled in
// place of the real module by the `test:unit` script.
const fs = require("fs");
const path = require("path");

const settings = new Map();
const messages = [];
let answers = [];

class Uri {
	constructor(fsPath) {
		this.fsPath = fsPath;
	}
	static file(p) {
		return new Uri(p);
	}
	static joinPath(base, ...parts) {
		return new Uri(path.join(base.fsPath, ...parts));
	}
}

function respond(kind, text, ...items) {
	messages.push({ kind, text, items });
	return Promise.resolve(answers.shift());
}

module.exports = {
	Uri,
	ProgressLocation: { Notification: 15 },
	ExtensionMode: { Production: 1, Development: 2, Test: 3 },
	workspace: {
		getConfiguration(section) {
			return {
				get: (key) => settings.get(`${section}.${key}`),
				update: async (key, value) => {
					if (value === undefined) settings.delete(`${section}.${key}`);
					else settings.set(`${section}.${key}`, value);
				},
			};
		},
		fs: {
			delete: async (uri) => {
				if (!fs.existsSync(uri.fsPath)) throw new Error("ENOENT");
				fs.rmSync(uri.fsPath, { recursive: true, force: true });
			},
			createDirectory: async (uri) => fs.mkdirSync(uri.fsPath, { recursive: true }),
			writeFile: async (uri, data) => fs.writeFileSync(uri.fsPath, data),
			stat: async (uri) => fs.statSync(uri.fsPath),
		},
	},
	window: {
		showInformationMessage: (text, ...items) => respond("info", text, ...items),
		showWarningMessage: (text, ...items) => respond("warning", text, ...items),
		showErrorMessage: (text, ...items) => respond("error", text, ...items),
		withProgress: (_options, task) => task({ report() {} }),
	},

	// Test controls, not part of the real API.
	__test: {
		settings,
		messages,
		answer(...next) {
			answers = next;
		},
		reset() {
			settings.clear();
			messages.length = 0;
			answers = [];
		},
	},
};
