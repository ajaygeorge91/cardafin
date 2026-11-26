// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Staking transactions, checked against CML (@lucid-evolution/cml, the
// library Lucid builds with) when they were made: each certificate is the
// bytes CML writes for it; each transaction has the id CML computes, the fee
// CML's min_no_script_fee asks for, and balances with CML's get_implicit_input
// and get_deposit (key deposit 2 ada). The keys are CIP-1852 account 0 of
// entropy 00 01 02 … 1f — a throwaway. The signatures are real.
// Core's own tests rebuild every transaction from the same request and
// expect these bytes, offline.

import type { Certificate, Withdrawal } from "../core/tx.ts";
import type { Utxo } from "../core/types.ts";

export type StakingTxVector = {
  name: string;
  request: { certificates: Certificate[]; withdrawals: Withdrawal[]; keyDeposit?: bigint };
  bodyHex: string;
  hash: string;
  fee: bigint;
  deposit: bigint;
  refund: bigint;
  withdrawn: bigint;
  requiredSigners: string[];
  /** The whole signed transaction. */
  txHex: string;
};

export const STAKING = {
  stakeKeyHash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
  paymentKeyHash: "056305c39b39127c0c969dc0b72f0cad5728e2e14e58bb94a0abc0a7",
  changeKeyHash: "d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b",
  rewardAddress: "stake_test1uqww5l7q9laqqv7w6tnaad0adnqkxqthh0yy78pcdfs597gejrlds",
  pool: "pool1pu5jlj4q9w9jlxeu370a3c9myx47md5j5m2str0naunn2q3lkdy",
  poolKeyHash: "0f292fcaa02b8b2f9b3c8f9fd8e0bb21abedb692a6d5058df3ef2735",
} as const;

export const STAKING_UTXOS: readonly Utxo[] = [
  {
    txHash: "1111111111111111111111111111111111111111111111111111111111111111",
    outputIndex: 0,
    address: "addr_test1qqzkxpwrnvu3ylqvj6wupde0pjk4w28zu9893wu55z4upfcuafluqtl6qqeua5h8m66l6mxpvvqh0w7gfuwrs6npgtus705qux",
    assets: {
      lovelace: 5000000n,
    },
  },
  {
    txHash: "2222222222222222222222222222222222222222222222222222222222222222",
    outputIndex: 1,
    address: "addr_test1qr24p84s76tss9e0rxdf0uwcytft267quszpzl7esv9h8zcuafluqtl6qqeua5h8m66l6mxpvvqh0w7gfuwrs6npgtustgtv6v",
    assets: {
      lovelace: 30000000n,
      abababababababababababababababababababababababababababab44524950: 7n,
    },
  },
];

/** Each certificate and the CBOR CML writes for it. */
export const CERTIFICATE_VECTORS: readonly { cert: Certificate; cbor: string }[] = [
  {
    cert: {
      type: "stakeRegistration",
      credential: {
        kind: "key",
        hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
      },
    },
    cbor: "82008200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
  },
  {
    cert: {
      type: "stakeRegistration",
      credential: {
        kind: "key",
        hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
      },
      deposit: 2000000n,
    },
    cbor: "83078200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f91a001e8480",
  },
  {
    cert: {
      type: "stakeDeregistration",
      credential: {
        kind: "key",
        hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
      },
    },
    cbor: "82018200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
  },
  {
    cert: {
      type: "stakeDeregistration",
      credential: {
        kind: "key",
        hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
      },
      refund: 2000000n,
    },
    cbor: "83088200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f91a001e8480",
  },
  {
    cert: {
      type: "stakeDelegation",
      credential: {
        kind: "key",
        hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
      },
      poolKeyHash: "0f292fcaa02b8b2f9b3c8f9fd8e0bb21abedb692a6d5058df3ef2735",
    },
    cbor: "83028200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581c0f292fcaa02b8b2f9b3c8f9fd8e0bb21abedb692a6d5058df3ef2735",
  },
  {
    cert: {
      type: "voteDelegation",
      credential: {
        kind: "key",
        hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
      },
      drep: {
        kind: "abstain",
      },
    },
    cbor: "83098200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f98102",
  },
  {
    cert: {
      type: "voteDelegation",
      credential: {
        kind: "key",
        hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
      },
      drep: {
        kind: "noConfidence",
      },
    },
    cbor: "83098200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f98103",
  },
  {
    cert: {
      type: "voteDelegation",
      credential: {
        kind: "key",
        hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
      },
      drep: {
        kind: "key",
        hash: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      },
    },
    cbor: "83098200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f98200581ccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  },
];

export const STAKING_TX_VECTORS: readonly StakingTxVector[] = [
  {
    name: "register (Conway reg_cert) and delegate",
    request: {
      certificates: [
        {
          type: "stakeRegistration",
          credential: {
            kind: "key",
            hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
          },
          deposit: 2000000n,
        },
        {
          type: "stakeDelegation",
          credential: {
            kind: "key",
            hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
          },
          poolKeyHash: "0f292fcaa02b8b2f9b3c8f9fd8e0bb21abedb692a6d5058df3ef2735",
        },
      ],
      withdrawals: [],
    },
    bodyHex: "a50081825820222222222222222222222222222222222222222222222222222222222222222201018182583900d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9821a01a885a3a1581cababababababababababababababababababababababababababababa1444452495007021a0002b95d048283078200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f91a001e848083028200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581c0f292fcaa02b8b2f9b3c8f9fd8e0bb21abedb692a6d5058df3ef27350e82581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581cd5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b",
    hash: "74ef7cd24fb14c32cfe05f5d1df7d9ef4c76e57afc4da74aad1b093406824691",
    fee: 178525n,
    deposit: 2000000n,
    refund: 0n,
    withdrawn: 0n,
    requiredSigners: [
      "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
      "d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b",
    ],
    txHex: "84a50081825820222222222222222222222222222222222222222222222222222222222222222201018182583900d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9821a01a885a3a1581cababababababababababababababababababababababababababababa1444452495007021a0002b95d048283078200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f91a001e848083028200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581c0f292fcaa02b8b2f9b3c8f9fd8e0bb21abedb692a6d5058df3ef27350e82581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581cd5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738ba100828258203d004370d277c92c3b6a3eb1b14d5755e5c37076175c192c4aa27ce79d99bd03584081ef7d66c798703ca12d98e72f5a3423ebbc55c39aaa7d1196770d51fa2b227ba8e6e84ab3b6bbda411772af394b4f4f38c521e689d27f13ce5870eddb164b018258200e5f392a81adc2c8b28bae48be0462a9a1a9cf4a9740d4895843678cbe9be8fb584021009ac3efd5b5a3726d21d2e9941c547c550df058acd3494aa5115d15ecb81ca547e8e8bce263625d51e2df55f01156b97845f4137523abdceb663a2cfd370ef5f6",
  },
  {
    name: "register (legacy) and delegate",
    request: {
      certificates: [
        {
          type: "stakeRegistration",
          credential: {
            kind: "key",
            hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
          },
        },
        {
          type: "stakeDelegation",
          credential: {
            kind: "key",
            hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
          },
          poolKeyHash: "0f292fcaa02b8b2f9b3c8f9fd8e0bb21abedb692a6d5058df3ef2735",
        },
      ],
      withdrawals: [],
      keyDeposit: 2000000n,
    },
    bodyHex: "a50081825820222222222222222222222222222222222222222222222222222222222222222201018182583900d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9821a01a8867fa1581cababababababababababababababababababababababababababababa1444452495007021a0002b881048282008200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f983028200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581c0f292fcaa02b8b2f9b3c8f9fd8e0bb21abedb692a6d5058df3ef27350e82581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581cd5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b",
    hash: "c7da8751b6e12a83366b5de9e2810bace8076d53f835ebcdbf32d80a80eea9a6",
    fee: 178305n,
    deposit: 2000000n,
    refund: 0n,
    withdrawn: 0n,
    requiredSigners: [
      "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
      "d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b",
    ],
    txHex: "84a50081825820222222222222222222222222222222222222222222222222222222222222222201018182583900d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9821a01a8867fa1581cababababababababababababababababababababababababababababa1444452495007021a0002b881048282008200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f983028200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581c0f292fcaa02b8b2f9b3c8f9fd8e0bb21abedb692a6d5058df3ef27350e82581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581cd5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738ba100828258203d004370d277c92c3b6a3eb1b14d5755e5c37076175c192c4aa27ce79d99bd0358405ee5e0ec0b4daab54131df1aa4ac305fd24cede4c30b3d2983affafc94d25ada7393b65e25166e1fe8812bad3f01d12e4b0f9c4f62e6b6ddc09f9e43769b28068258200e5f392a81adc2c8b28bae48be0462a9a1a9cf4a9740d4895843678cbe9be8fb5840756ca3d21ea7d4e9c04c8aa5d6a0e7b3f4b6cfc620d6d5fc775d72720fc12ba46922a213daaab298111de1797afb56dcb4cb8e344864fd9b85ea2f3afc096207f5f6",
  },
  {
    name: "withdraw rewards, with a vote delegation to abstain",
    request: {
      certificates: [
        {
          type: "voteDelegation",
          credential: {
            kind: "key",
            hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
          },
          drep: {
            kind: "abstain",
          },
        },
      ],
      withdrawals: [
        {
          rewardAddress: "stake_test1uqww5l7q9laqqv7w6tnaad0adnqkxqthh0yy78pcdfs597gejrlds",
          amount: 1234567n,
        },
      ],
    },
    bodyHex: "a60081825820222222222222222222222222222222222222222222222222222222222222222201018182583900d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9821a01d9e5a6a1581cababababababababababababababababababababababababababababa1444452495007021a0002b461048183098200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9810205a1581de01cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f91a0012d6870e82581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581cd5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b",
    hash: "7ce817c627ab0c54a803d2944492d82b748281b91a96561e3d02bcb0dadbe9d6",
    fee: 177249n,
    deposit: 0n,
    refund: 0n,
    withdrawn: 1234567n,
    requiredSigners: [
      "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
      "d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b",
    ],
    txHex: "84a60081825820222222222222222222222222222222222222222222222222222222222222222201018182583900d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9821a01d9e5a6a1581cababababababababababababababababababababababababababababa1444452495007021a0002b461048183098200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9810205a1581de01cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f91a0012d6870e82581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581cd5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738ba100828258203d004370d277c92c3b6a3eb1b14d5755e5c37076175c192c4aa27ce79d99bd0358406068e892b0f50bb963636d3293c837b3084ca7f9c622138d53e1a59ff8a75253096cd7fdde9476a6acb87bb891c00a1bf63c3219fe0b441ecf7a1f47e90d8c068258200e5f392a81adc2c8b28bae48be0462a9a1a9cf4a9740d4895843678cbe9be8fb58404e1b0cef49c7cc90549d34d1eb8cb566281910529868cf5d119b13188838557ebc1dfc6797ad4204836bf377ce578056e98bcc5dc4555a4d6fcd41a43719aa0bf5f6",
  },
  {
    name: "withdraw everything and deregister (Conway unreg_cert)",
    request: {
      certificates: [
        {
          type: "stakeDeregistration",
          credential: {
            kind: "key",
            hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
          },
          refund: 2000000n,
        },
      ],
      withdrawals: [
        {
          rewardAddress: "stake_test1uqww5l7q9laqqv7w6tnaad0adnqkxqthh0yy78pcdfs597gejrlds",
          amount: 3000000n,
        },
      ],
    },
    bodyHex: "a60081825820222222222222222222222222222222222222222222222222222222222222222201018182583900d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9821a021359dba1581cababababababababababababababababababababababababababababa1444452495007021a0002b4e5048183088200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f91a001e848005a1581de01cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f91a002dc6c00e82581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581cd5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b",
    hash: "ba0d09cc1fbfc7b248db46eca1579785d9074ec099430764b85bb64f4e8fbd4d",
    fee: 177381n,
    deposit: 0n,
    refund: 2000000n,
    withdrawn: 3000000n,
    requiredSigners: [
      "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
      "d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b",
    ],
    txHex: "84a60081825820222222222222222222222222222222222222222222222222222222222222222201018182583900d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9821a021359dba1581cababababababababababababababababababababababababababababa1444452495007021a0002b4e5048183088200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f91a001e848005a1581de01cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f91a002dc6c00e82581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581cd5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738ba100828258203d004370d277c92c3b6a3eb1b14d5755e5c37076175c192c4aa27ce79d99bd03584032ecd8bcde128f523dc68c1313afb4b5649a766299cb1912a96f36e7e727fa9e09076e9d574ad69b1c130621447643758846e6c84211655f14d46aeaf613fe058258200e5f392a81adc2c8b28bae48be0462a9a1a9cf4a9740d4895843678cbe9be8fb5840adb5751dc66cb73b2b89bb85c2fea4da79b44f58e1abc9bd4e1f71d942c41d440abc0cca9971010cdba424eb2fc6fdb41c91ca28c2186e7c4fac8f4092f6af04f5f6",
  },
  {
    name: "deregister (legacy)",
    request: {
      certificates: [
        {
          type: "stakeDeregistration",
          credential: {
            kind: "key",
            hash: "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
          },
        },
      ],
      withdrawals: [],
      keyDeposit: 2000000n,
    },
    bodyHex: "a50081825820222222222222222222222222222222222222222222222222222222222222222201018182583900d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9821a01e59a7fa1581cababababababababababababababababababababababababababababa1444452495007021a0002ad81048182018200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f90e82581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581cd5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b",
    hash: "b884260b0f0cb70ca36d89fe48f40301d40c4014230ffd672c36a7bee9c84bed",
    fee: 175489n,
    deposit: 0n,
    refund: 2000000n,
    withdrawn: 0n,
    requiredSigners: [
      "1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9",
      "d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b",
    ],
    txHex: "84a50081825820222222222222222222222222222222222222222222222222222222222222222201018182583900d5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738b1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9821a01e59a7fa1581cababababababababababababababababababababababababababababa1444452495007021a0002ad81048182018200581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f90e82581c1cea7fc02ffa0033ced2e7deb5fd6cc1630177bbc84f1c386a6142f9581cd5509eb0f69708172f199a97f1d822d2b56bc0e404117fd9830b738ba100828258203d004370d277c92c3b6a3eb1b14d5755e5c37076175c192c4aa27ce79d99bd035840436c86f1d9d20854e68cf87d3a134d3692f34e233c85146d4428a06b0298f3c5bdcce2c156cbe59d6f720e4f5361aa0da4a81e9bef67674e7e12a8bb836c17058258200e5f392a81adc2c8b28bae48be0462a9a1a9cf4a9740d4895843678cbe9be8fb5840c9477934e90c7bec7d47534f6ae8f99283a0e55c75d031433a92227c5568072e0e175a39a01318f6f1d462ee939ad7ae1cdd07511392fb66d23b1f94f6630a05f5f6",
  },
];
