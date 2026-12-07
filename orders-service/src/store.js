'use strict';

const fs = require('fs');
const path = require('path');

const KEEP_MS = 14 * 24 * 60 * 60 * 1000;

// Remembers which payment references have already been emailed, and how far
// the Paystack check has got. Saved as one small JSON file in STATE_DIR,
// which on Railway is a mounted volume, so it survives restarts and
// redeploys. Without STATE_DIR it only lives in memory.
function createStore(dir, log = console, now = Date.now) {
	let state = { cursor: null, processed: {} };
	let file = null;

	function save() {
		if (!file) return;
		const tmp = file + '.tmp';
		fs.writeFileSync(tmp, JSON.stringify(state));
		fs.renameSync(tmp, file);
	}

	if (dir) {
		try {
			fs.mkdirSync(dir, { recursive: true });
			const candidate = path.join(dir, 'orders-state.json');
			if (fs.existsSync(candidate)) {
				const loaded = JSON.parse(fs.readFileSync(candidate, 'utf8'));
				state = { cursor: loaded.cursor || null, processed: loaded.processed || {} };
			}
			file = candidate;
			save(); // proves the folder is writable
		} catch (err) {
			log.error('[store] cannot use ' + dir + ', remembering orders in memory only:', err.message);
			file = null;
		}
	}

	return {
		persistent: () => !!file,
		has: ref => Object.prototype.hasOwnProperty.call(state.processed, ref),
		add(ref) {
			const cutoff = now() - KEEP_MS;
			Object.keys(state.processed).forEach(r => { if (state.processed[r] < cutoff) delete state.processed[r]; });
			state.processed[ref] = now();
			save();
		},
		getCursor: () => state.cursor,
		setCursor(iso) { state.cursor = iso; save(); },
		count: () => Object.keys(state.processed).length
	};
}

module.exports = { createStore };
