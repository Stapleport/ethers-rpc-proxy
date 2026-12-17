#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const MAINNETS = [
    1,
    10,
    25,
    56,
    100,
    137,
    146,
    204,
    250,
    321,
    324,
    8453,
    42161,
    43114,
    5000,
    59144,
    534352,
];
const TESTNETS = [
    97,
    80002,
    84532,
    421614,
    11155111,
    11155420,
];
const WHITELIST = new Set([...MAINNETS, ...TESTNETS]);
const CHAINLIST_URL = 'https://chainlist.org/rpcs.json';
const MAX_RPCS_PER_CHAIN = 10;

const RPC_PREFERENCE = [
    /bnbchain\.org|bsc-dataseed/i,
    /publicnode\.com/i,
    /1rpc\.io/i,
    /drpc\.org/i,
    /nodies\.app/i,
    /llamarpc\.com/i,
    /blastapi\.io/i,
    /ankr\.com|rpc\.ankr\.com/i,
    /arbitrum\.io\/rpc|arb1\.arbitrum\.io/i,
    /mainnet\.base\.org|sepolia\.base\.org/i,
    /polygon-rpc\.com/i,
    /avax\.network|avalanche/i,
    /soniclabs\.com|kcc\.network/i,
];

const TRACKING_RANK = { none: 0, limited: 2, yes: 3 };
const PLACEHOLDER_RE = /\$\{|<|>|api[_-]?key|your[_-]?key|vk_demo/i;

const useFetch = process.argv.includes('--fetch');
const inputIdx = process.argv.indexOf('--input');
const inputFile = inputIdx !== -1 ? process.argv[inputIdx + 1] : path.join(ROOT, 'lib', 'rpcs.json');
const rawText = useFetch
    ? await fetch(CHAINLIST_URL).then((res) => {
        if (!res.ok) throw new Error(`Failed to fetch ${CHAINLIST_URL}: HTTP ${res.status}`);
        return res.text();
    })
    : readFileSync(inputFile, 'utf8');
const source = JSON.parse(rawText);

const kept = [];
const missing = [];
for (const chainId of [...MAINNETS, ...TESTNETS]) {
    const chain = source.find((c) => Number(c.chainId) === chainId);
    if (!chain) {
        missing.push(chainId);
        continue;
    }

    const seen = new Set();
    const candidates = (chain.rpc || [])
        .map((r) => (typeof r === 'string' ? { url: r } : r))
        .filter((r) => {
            const u = String(r?.url || '').trim();
            if (!u.startsWith('https://') || PLACEHOLDER_RE.test(u)) return false;
            if (seen.has(u)) return false;
            seen.add(u);
            return true;
        });
    candidates.sort((a, b) => (
        prefScore(a.url) - prefScore(b.url)
        || trackingScore(a.tracking) - trackingScore(b.tracking)
        || a.url.length - b.url.length
    ));
    const rpc = candidates.slice(0, MAX_RPCS_PER_CHAIN).map(({ url }) => ({ url }));

    kept.push({
        chainId: Number(chain.chainId),
        name: chain.name,
        shortName: chain.shortName,
        nativeCurrency: {
            name: chain.nativeCurrency?.name,
            symbol: chain.nativeCurrency?.symbol,
            decimals: chain.nativeCurrency?.decimals,
        },
        rpc,
    });
}

function prefScore(url) {
    const idx = RPC_PREFERENCE.findIndex((re) => re.test(url));
    return idx === -1 ? RPC_PREFERENCE.length : idx;
}

function trackingScore(tracking) {
    return TRACKING_RANK[tracking] ?? 1;
}

const outFile = path.join(ROOT, 'lib', 'rpcs.json');
const sizeBefore = rawText.length;
writeFileSync(outFile, JSON.stringify(kept, null, 2) + '\n');
const sizeAfter = readFileSync(outFile, 'utf8').length;
console.log(`[trim-rpcs] ${source.length} 链 → ${kept.length} 链（主网 ${MAINNETS.length} + 测试网 ${TESTNETS.length}）`);
console.log(`[trim-rpcs] 体积 ${(sizeBefore / 1024 / 1024).toFixed(2)}MB → ${(sizeAfter / 1024).toFixed(1)}KB`);
if (missing.length) console.warn(`[trim-rpcs] 白名单里找不到的 chainId: ${missing.join(', ')}`);
