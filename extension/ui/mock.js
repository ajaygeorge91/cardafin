// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Fixture answers for every message-API method (extension/ARCHITECTURE.md), so
// a UI page opened outside the extension renders something real. Only kit.js
// loads this, and only when chrome.runtime is absent.
//
// Pick a state with the page's query string:
//   ?state=new | locked | unlocked (default)   ?request=connect | signTx | signData | cardafinLogin
//   ?linked=0 to show no cardafin link

const q = new URLSearchParams(globalThis.location?.search ?? '');
const status = q.get('state') ?? 'unlocked';
const linked = q.get('linked') !== '0';

const POLICY_DRIP = '8d6d10a5f1c2b7e9d4a3f6c8b1e2d5a7c9f0b3e6d1a4c7f2b5e8d0a3';
const POLICY_IVN = 'dc6a0d3e9b1f4c7a2d5e8b0f3c6a9d1e4b7f0c2a5d8e1b4f7a0c3d2465';
const POLICY_PLOT = 'a3bc1d7e2f5a8c0b3d6e9f1a4c7b0d2e5f8a1c4b7d0e3f6a9c2b5df95c';
const POLICY_ART = 'f00d1e5a8b2c4d6e9f1a3b5c7d9e0f2a4b6c8d0e1f3a5b7c9d1e3f5a7b9c';

const hex = (s) => [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, '0')).join('');

const assets = [
  { unit: 'lovelace', policyId: '', assetNameHex: '', name: 'ADA', ticker: 'ADA', decimals: 6, quantity: '4581090000', fingerprint: '', isNft: false, image: null },
  { unit: POLICY_IVN + hex('IVN'), policyId: POLICY_IVN, assetNameHex: hex('IVN'), name: 'IvanCoin', ticker: 'IVN', decimals: 0, quantity: '1000', fingerprint: 'asset1dc6a0d…2465', isNft: false, image: null },
  { unit: POLICY_DRIP + hex('DRIP'), policyId: POLICY_DRIP, assetNameHex: hex('DRIP'), name: 'DRIP', ticker: 'DRIP', decimals: 0, quantity: '800', fingerprint: 'asset18d6d10…88f3', isNft: false, image: null },
  { unit: POLICY_PLOT + hex('PLOT'), policyId: POLICY_PLOT, assetNameHex: hex('PLOT'), name: 'PLOT', ticker: 'PLOT', decimals: 2, quantity: '1500', fingerprint: 'asset1a3bc1d…f95c', isNft: false, image: null },
  { unit: POLICY_ART + hex('IvanArt01'), policyId: POLICY_ART, assetNameHex: hex('IvanArt01'), name: 'IvanArt01', ticker: '', decimals: 0, quantity: '1', fingerprint: 'asset18c2x42…7t7f', isNft: true, image: null },
  { unit: POLICY_ART + hex('PlotmapDeed20'), policyId: POLICY_ART, assetNameHex: hex('PlotmapDeed20'), name: 'PlotmapDeed20', ticker: '', decimals: 0, quantity: '1', fingerprint: 'asset1jlnkca…5d02', isNft: true, image: null },
  { unit: POLICY_ART + hex('BadgeGold'), policyId: POLICY_ART, assetNameHex: hex('BadgeGold'), name: 'CardafinBadgeGold', ticker: '', decimals: 0, quantity: '1', fingerprint: 'asset1c4zz57…gfr', isNft: true, image: null },
];

const now = Date.UTC(2026, 10, 25, 10, 42);
const hour = 3600e3;
const ada = (n) => ({ unit: 'lovelace', name: 'ADA', quantity: String(n), decimals: 6 });
const tok = (a, n) => ({ unit: a.unit, name: a.ticker || a.name, quantity: String(n), decimals: a.decimals });

const activity = [
  { hash: '5cee6079fb2a1c4d8e0f3b6a9c2d5e8f1a4b7c0d3e6f9a2b5c8d1e4f7a66ad50', at: now, kind: 'sent', deltas: [tok(assets[2], -100), ada(-1344798)], counterparty: '@heidi', fee: '174798' },
  { hash: '1681dc43cf7e2a5b8d1c4f7a0e3b6d9c2f5a8e1b4d7c0f3a6e9b2d5c8faf3697', at: now - 24 * hour, kind: 'received', deltas: [ada(800000000)], counterparty: 'Aurora Labs', fee: '171837' },
  { hash: 'bd3b0bb2a3c6f9e2d5a8b1c4e7f0a3d6b9c2e5f8a1d4b7e0c3f6a9d2b5eda71b8', at: now - 30 * hour, kind: 'stake', deltas: [ada(3120000)], counterparty: 'Staking reward · epoch 499', fee: '0' },
  { hash: 'cdfb9190de4a7b0c3d6e9f2a5b8c1d4e7f0a3b6c9d2e5f8a1b4c7d0e3f657eae0', at: now - 96 * hour, kind: 'mint', deltas: [tok(assets[1], 1000), ada(-180341)], counterparty: 'You minted IVN', fee: '180341' },
  { hash: '779fe75926a3d6b9c2e5f8a1d4b7e0c3f6a9d2b5e8c1f4a7d0b3e6c9f2a55fc0ef', at: now - 120 * hour, kind: 'contract', deltas: [ada(-25000000), tok(assets[5], 1)], counterparty: 'plotmap.com', fee: '212003' },
];

const pools = [
  { id: 'pool1eco0000000000000000000000000000000000000000000000000001', ticker: 'ECO', name: 'Eco Nodes', saturation: 0.38, margin: 0.015, fixedCost: '340000000', delegators: 530, current: true },
  { id: 'pool1gold000000000000000000000000000000000000000000000000002', ticker: 'GOLD', name: 'Golden Hour', saturation: 0.14, margin: 0, fixedCost: '340000000', delegators: 212, current: false },
  { id: 'pool1bye00000000000000000000000000000000000000000000000000003', ticker: 'BYE', name: 'Sunset Pool', saturation: 0.04, margin: 0.03, fixedCost: '340000000', delegators: 41, current: false },
  { id: 'pool1star000000000000000000000000000000000000000000000000004', ticker: 'STAR', name: 'Starlight Stake', saturation: 0.58, margin: 0.01, fixedCost: '340000000', delegators: 904, current: false },
  { id: 'pool1full000000000000000000000000000000000000000000000000005', ticker: 'FULL', name: 'Packed Pool', saturation: 1.12, margin: 0.005, fixedCost: '340000000', delegators: 2310, current: false },
];

const RECEIVE = 'addr_test1qr4v7yp7lmavf0q2ygyz6r8fu4dgxwqnd7a2rgrs8ufyq8n0t3c9e2vdw8yqh8j7s2swftxa8';
const STAKE = 'stake_test1urqdh6gch0wvaq0d4c9cjxr0wl3fvkvt9tvnh5u2l4qvwkcw8gnvg';

const wallets = [
  { id: 'w-grace', name: 'Grace', kind: 'hd', accounts: [{ index: 0, name: 'Account 0' }, { index: 1, name: 'Savings' }] },
  { id: 'w-heidi', name: 'Heidi', kind: 'hd', accounts: [{ index: 0, name: 'Account 0' }] },
  { id: 'w-treasury', name: 'Treasury', kind: 'watch', accounts: [{ index: 0, name: 'Watch-only' }] },
];

const requests = {
  connect: { id: 'r1', origin: 'https://plotmap.com', kind: 'connect', network: 'preview', account: { walletId: 'w-grace', index: 0, name: 'Grace · Account 0' }, summary: {} },
  signTx: {
    id: 'r2', origin: 'https://plotmap.com', kind: 'signTx', network: 'preview', account: { walletId: 'w-grace', index: 0, name: 'Grace · Account 0' },
    summary: {
      leaving: [ada(25000000), tok(assets[2], 100)],
      receiving: [tok(assets[5], 1)],
      fee: '171837',
      to: ['addr_test1vpu6pup4mf8w3t7xk0q9c2yh5n4e3tqut36k'],
      raw: '84a400818258205cee6079fb…',
    },
  },
  signData: { id: 'r3', origin: 'https://example.org', kind: 'signData', network: 'preview', account: { walletId: 'w-grace', index: 0, name: 'Grace · Account 0' }, summary: { address: STAKE, text: 'Please sign to prove you own this wallet.\nNonce: 8f2c1d' } },
  cardafinLogin: { id: 'r4', origin: 'https://cardafin.com', kind: 'cardafinLogin', network: 'preview', account: { walletId: 'w-grace', index: 0, name: 'Grace · Account 0' }, summary: { username: 'grace' } },
};

let state = {
  status,
  network: 'preview',
  wallets,
  active: { walletId: 'w-grace', account: 0 },
  settings: { autoLockMinutes: 15, mainnetEnabled: false, currency: null, devServer: 'http://localhost:8787' },
  cardafin: linked ? { linked: true, username: 'grace', server: 'https://cardafin.com' } : { linked: false, username: null, server: 'https://cardafin.com' },
};
let sites = [
  { origin: 'https://plotmap.com', networks: ['preview'], account: 'Grace · Account 0', connectedAt: now - 48 * hour },
  { origin: 'http://localhost:8787', networks: ['preview'], account: 'Grace · Account 0', connectedAt: now - 2 * hour },
];
let book = [
  { id: 'b1', name: 'Heidi', address: '@heidi' },
  { id: 'b2', name: 'Bean & Co.', address: 'addr_test1qz03nr8j2v4x6c8b0n2m4k6j8h0g2f4d6s8a0q2w4e6r8t0y2u4i6o8p2s6ek52q' },
];

const WORDS = 'ocean tackle pistol gentle valve lunar sketch acoustic broom hover pledge sample dizzy almost focus rural ripple shiver lottery fiber frost novel stable cradle'.split(' ');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (code, message) => { throw { code, message }; };

const handlers = {
  'state.get': () => structuredClone(state),
  'vault.generateMnemonic': () => ({ words: WORDS }),
  'vault.create': () => { state.status = 'unlocked'; return { walletId: 'w-new' }; },
  'vault.import': () => { state.status = 'unlocked'; return { walletId: 'w-new' }; },
  'vault.unlock': ({ password }) => { if (password === 'wrong') fail('BAD_PASSWORD', 'That password is not right.'); state.status = 'unlocked'; return {}; },
  'vault.lock': () => { state.status = 'locked'; return {}; },
  'vault.changePassword': () => ({}),
  'vault.revealMnemonic': () => ({ words: WORDS }),
  'wallets.addWatch': () => ({ walletId: 'w-watch' }),
  'wallets.rename': () => ({}),
  'wallets.remove': () => ({}),
  'accounts.add': () => ({ index: 2 }),
  'accounts.rename': () => ({}),
  'active.set': ({ walletId, account }) => { state.active = { walletId, account }; return {}; },
  'network.set': ({ network }) => { if (network === 'mainnet' && !state.settings.mainnetEnabled) fail('MAINNET_DISABLED', 'Turn on mainnet in Settings first.'); state.network = network; return {}; },
  'settings.set': (p) => { Object.assign(state.settings, p); return {}; },
  'portfolio.get': () => ({ assets: structuredClone(assets), lovelace: { total: '4581090000', spendable: '4577050000', lockedWithTokens: '4040000' } }),
  'activity.list': () => ({ items: structuredClone(activity) }),
  'addresses.get': () => ({ receive: RECEIVE, change: RECEIVE.replace('qr4v', 'qx9y'), stake: STAKE, used: [{ address: RECEIVE, path: "m/1852'/1815'/0'/0/0" }] }),
  'send.quote': ({ to, assets: picked }) => {
    if (!to) fail('INVALID', 'Enter who to send to.');
    const viaCardafin = to.startsWith('@') || to.includes('@');
    return {
      quoteId: 'q1', kind: 'send',
      to: { display: viaCardafin ? to : to, address: viaCardafin ? 'addr_test1qpu6…oneTime' : to, via: viaCardafin ? 'cardafin' : 'address' },
      fee: '178261', deposit: '0',
      leaving: picked.map((p) => { const a = assets.find((x) => x.unit === p.unit); return { unit: p.unit, name: a?.ticker || a?.name, quantity: p.quantity, decimals: a?.decimals ?? 0 }; }),
      minAdaAdded: picked.some((p) => p.unit !== 'lovelace') ? '1189560' : '0',
      expiresAt: Date.now() + 15 * 60e3,
    };
  },
  'send.submit': async ({ password }) => { await wait(400); if (password === 'wrong') fail('BAD_PASSWORD', 'That password is not right.'); return { hash: activity[0].hash }; },
  'staking.get': () => ({ registered: true, pool: pools[0], rewards: '7770000', deposit: '2000000', earned: '41060000', nextRewardAt: now + 48 * hour }),
  'staking.pools': ({ query }) => ({ pools: pools.filter((p) => !query || `${p.ticker} ${p.name}`.toLowerCase().includes(query.toLowerCase())) }),
  'staking.quote': ({ action, poolId }) => ({ quoteId: 'q2', kind: action, to: { display: pools.find((p) => p.id === poolId)?.ticker ?? '', address: '', via: 'address' }, fee: '183917', deposit: action === 'stop' ? '-2000000' : '0', leaving: [], minAdaAdded: '0', expiresAt: Date.now() + 15 * 60e3 }),
  'staking.submit': async () => { await wait(400); return { hash: activity[2].hash }; },
  'sites.list': () => ({ sites: structuredClone(sites) }),
  'sites.revoke': ({ origin }) => { sites = sites.filter((s) => s.origin !== origin); return {}; },
  'approvals.current': () => structuredClone(requests[q.get('request') ?? 'signTx']),
  'approvals.resolve': async ({ approve, password }) => { await wait(300); if (approve && password === 'wrong') fail('BAD_PASSWORD', 'That password is not right.'); return {}; },
  'addressBook.list': () => ({ entries: structuredClone(book) }),
  'addressBook.add': ({ name, address }) => { const id = `b${book.length + 1}`; book.push({ id, name, address }); return { id }; },
  'addressBook.remove': ({ id }) => { book = book.filter((b) => b.id !== id); return {}; },
  'cardafin.link': () => { state.cardafin = { linked: true, username: 'grace', server: 'https://cardafin.com' }; return { username: 'grace' }; },
  'cardafin.unlink': () => { state.cardafin = { linked: false, username: null, server: state.cardafin.server }; return {}; },
  'cardafin.profile': () => ({ username: 'grace', displayName: 'Grace Hopper', avatarInitial: 'G' }),
  'cardafin.notifications': () => ({ items: [{ id: 'n1', text: '@heidi sent you 120 ADA', at: now - 2 * hour, href: 'https://cardafin.com/wallets' }] }),
};

export async function answer(method, params) {
  const fn = handlers[method];
  if (!fn) fail('NOT_FOUND', `mock has no ${method}`);
  if (state.status !== 'unlocked' && !['state.get', 'vault.unlock', 'vault.generateMnemonic', 'vault.create', 'vault.import'].includes(method)) {
    fail('LOCKED', 'The wallet is locked.');
  }
  return fn(params);
}
