import test from 'node:test';
import assert from 'node:assert/strict';
import {
    rpcConfig,
    executeWithFailover,
    selectOrderedNodes,
    recordNodeSuccess,
    recordNodeFailure,
    resetNodeHealth,
    getNodeHealthSnapshot,
    isRetryableNodeError,
} from '../lib/rpcHandler.js';

test('rpcs.json from chainlist has multi-node pools without placeholders', () => {
    assert.ok(rpcConfig.length >= 20);
    for (const chain of rpcConfig) {
        assert.ok(Array.isArray(chain.rpc) && chain.rpc.length >= 1, `chain ${chain.chainId} has rpcs`);
        for (const { url } of chain.rpc) {
            assert.ok(url.startsWith('https://') || url.startsWith('http://127.0.0.1'), `valid url ${url}`);
            assert.ok(!/\$\{|<|>|api[_-]?key|your[_-]?key/i.test(url), `no placeholder in ${url}`);
        }
    }
    const base = rpcConfig.find((c) => c.chainId === 8453);
    assert.ok(base && base.rpc.length >= 8, `Base should have >= 8 RPCs, got ${base?.rpc?.length}`);
});

test('circuit breaker puts failed nodes in cooldown and prefers fast healthy nodes', () => {
    resetNodeHealth();
    const list = [{ url: 'https://a.rpc' }, { url: 'https://b.rpc' }, { url: 'https://c.rpc' }];
    const now = 1_000_000;
    recordNodeFailure('https://a.rpc', new Error('upstream HTTP 429'), now);
    recordNodeSuccess('https://b.rpc', 400, now);
    recordNodeSuccess('https://c.rpc', 80, now);

    const ordered = selectOrderedNodes(list, now + 1000).map((x) => x.url);
    assert.deepEqual(ordered, ['https://c.rpc', 'https://b.rpc', 'https://a.rpc']);

    const snap = getNodeHealthSnapshot(now + 1000);
    assert.equal(snap['https://a.rpc'].cooling, true);
    assert.equal(snap['https://a.rpc'].failures, 1);

    const recovered = selectOrderedNodes(list, now + 35_000).map((x) => x.url);
    assert.equal(recovered[2], 'https://b.rpc');
});

test('hedged failover races slow primary against secondary without waiting full timeout', async () => {
    resetNodeHealth();
    const chain = {
        chainId: 8453,
        name: 'Base',
        rpc: [{ url: 'https://slow.rpc' }, { url: 'https://fast.rpc' }],
    };
    const seen = [];
    const started = Date.now();
    const result = await executeWithFailover(
        chain,
        (url) => {
            seen.push(url);
            if (url === 'https://slow.rpc') {
                return new Promise((resolve) => setTimeout(() => resolve('slow-ok'), 2000));
            }
            return Promise.resolve('fast-ok');
        },
        { hedgeDelayMs: 30, attemptTimeoutMs: 3000, totalBudgetMs: 4000 },
    );
    assert.equal(result, 'fast-ok');
    assert.deepEqual(seen, ['https://slow.rpc', 'https://fast.rpc']);
    assert.ok(Date.now() - started < 500);
});

test('executeWithFailover retries retryable node errors and fails fast on business reverts', async () => {
    resetNodeHealth();
    const chain = {
        chainId: 56,
        name: 'BSC',
        rpc: [{ url: 'https://n1.rpc' }, { url: 'https://n2.rpc' }],
    };
    const res = await executeWithFailover(
        chain,
        async (url) => {
            if (url === 'https://n1.rpc') {
                const err = new Error('JSON-RPC error -32005: limit exceeded');
                err.retryable = true;
                throw err;
            }
            return '0x123';
        },
        { hedgeDelayMs: 500 },
    );
    assert.equal(res, '0x123');

    resetNodeHealth();
    let secondCalled = false;
    await assert.rejects(
        () => executeWithFailover(
            chain,
            async (url) => {
                if (url === 'https://n2.rpc') secondCalled = true;
                throw new Error('execution reverted: InsufficientOutput');
            },
            { hedgeDelayMs: 500 },
        ),
        /execution reverted/,
    );
    assert.equal(secondCalled, false);
});

test('isRetryableNodeError catches pruned/missing-trie and rate-limit messages', () => {
    assert.equal(isRetryableNodeError(new Error('missing trie node abc')), true);
    assert.equal(isRetryableNodeError(new Error('header not found')), true);
    assert.equal(isRetryableNodeError(new Error('too many requests')), true);
    assert.equal(isRetryableNodeError(new Error('execution reverted')), false);
});
