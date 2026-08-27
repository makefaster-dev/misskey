/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// Generates .br and .gz siblings for built frontend assets so the server can
// serve them with @fastify/static's `preCompressed` option instead of sending
// uncompressed bytes over the wire.

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const brotliCompress = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

const TARGET_DIRS = [
	'built/_frontend_vite_',
	'built/_frontend_embed_vite_',
	'built/_frontend_dist_',
];

// Text-like assets that compress well. Already-compressed formats
// (woff2, png, jpg, ico, gz, br) are excluded.
const COMPRESSIBLE = /\.(?:js|mjs|css|svg|json|txt|html|xml|map|webmanifest|wasm)$/;
const MIN_SIZE = 1024;

async function* walk(dir) {
	for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			yield* walk(full);
		} else if (entry.isFile()) {
			yield full;
		}
	}
}

async function compressFile(file) {
	const source = await fs.readFile(file);
	if (source.length < MIN_SIZE) return 0;

	const brFile = `${file}.br`;
	const gzFile = `${file}.gz`;
	const [brExists, gzExists] = await Promise.all([
		fs.stat(brFile).then(s => s.mtimeMs, () => -1).then(async m => m >= (await fs.stat(file)).mtimeMs),
		fs.stat(gzFile).then(s => s.mtimeMs, () => -1).then(async m => m >= (await fs.stat(file)).mtimeMs),
	]);

	const jobs = [];
	if (!brExists) {
		jobs.push(brotliCompress(source, {
			params: {
				[zlib.constants.BROTLI_PARAM_QUALITY]: 11,
				[zlib.constants.BROTLI_PARAM_SIZE_HINT]: source.length,
			},
		}).then(buf => fs.writeFile(brFile, buf)));
	}
	if (!gzExists) {
		jobs.push(gzip(source, { level: zlib.constants.Z_BEST_COMPRESSION }).then(buf => fs.writeFile(gzFile, buf)));
	}
	await Promise.all(jobs);
	return jobs.length;
}

export async function precompressAssets() {
	const files = [];
	for (const dir of TARGET_DIRS) {
		const abs = path.resolve(repoRoot, dir);
		try {
			await fs.access(abs);
		} catch {
			continue;
		}
		for await (const file of walk(abs)) {
			if (COMPRESSIBLE.test(file) && !file.endsWith('.br') && !file.endsWith('.gz')) {
				files.push(file);
			}
		}
	}

	const concurrency = Math.max(os.cpus().length, 2) * 2;
	let index = 0;
	let written = 0;
	await Promise.all(Array.from({ length: concurrency }, async () => {
		while (index < files.length) {
			const file = files[index++];
			written += await compressFile(file);
		}
	}));
	console.log(`[precompress-assets] ${files.length} files scanned, ${written} compressed variants written.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	await precompressAssets();
}
