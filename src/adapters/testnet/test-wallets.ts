// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The test wallets' public side: for each, accounts 0–3 with the account
// public key (CIP-1852 m/1852'/1815'/a', public key ‖ chain code) and the
// testnet stake address. No recovery phrase and no private key: those stay
// in test-wallet/. Written by scripts/test-wallets.mjs; do not edit by hand.

export type TestWalletAccount = { index: number; accountPublicKeyHex: string; rewardAddress: string };

export type TestWallet = {
  id: string;
  name: string;
  color: string;
  description: string;
  /** How many accounts the wallet uses; the rest are derivable but empty. */
  accountsInUse: number;
  accounts: readonly TestWalletAccount[];
};

export const TEST_WALLETS: readonly TestWallet[] = [
  {
    "id": "alice",
    "name": "Alice",
    "color": "#72bbec",
    "description": "Everyday wallet: two stake accounts, both delegated, ADA and a few tokens on receive and change addresses.",
    "accountsInUse": 2,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "39eb0e8c95dbbde25069dc6cd51918cd088e5d99d5de81ad1c9d36f1bfebc2e56b8f3a40c932063e8662b777eb2807b323000cc6377c1bc10baf6cc1af5a125a",
        "rewardAddress": "stake_test1up7vjf2dzgl39ssagkhg6xgadg0574lhp5nml6c4z2p63gceh8cmd"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "eeb0942abc852bc3f345fa09835d98dec582fa3062705a56022f57c763d3f5ccc43db79d39cfc6e29d08f2ce4237b52b3eea83e33ad8f4391a32a46392047a54",
        "rewardAddress": "stake_test1uzn5zz4l8fzycguqj7kwdws239jfgaxdvnkrv605mzqn6xg9w35ec"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "900696e3b702145e619e391d1df493a761a44e7fd7f4d69a340c9b52df146e12421a49c8b7c15a4349a8cbb44d1665bef42f79c788289eb09553cdf6b6d18f77",
        "rewardAddress": "stake_test1urmzw4fpxqv3p27k2hhj2fy5v6fcsvm7htq72x0f68rggegsx3h50"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "27258b9222f25bdaecdf5e913f6cb0c6470b356dff3806a590870facb014bc7f57be561ebe299fad7ad2b2d32c27eb9a84a3b58ea5221b42ebfc257d140952ee",
        "rewardAddress": "stake_test1uzvgfuqng8ux98mzsx4vjqnt2m4p96snydzk6rpw2rprlksppwsqt"
      }
    ]
  },
  {
    "id": "bob",
    "name": "Bob",
    "color": "#6fd3a2",
    "description": "NFT collector: twenty NFTs on twenty addresses, and one hidden at address 57.",
    "accountsInUse": 1,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "7ea07b6874be76f80c76a8b8f47595d561e391371e664e0b20d2cb299a612e4c70863d310cd5269b19466b080dd26c083fc1c12450767f7ba2bc956f5808e345",
        "rewardAddress": "stake_test1up43yszarsq2p47c7cqf5m2hyyx0kjt308dqzx25922gvvsxxn2fr"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "549b04e1112764d28c0308db303fbac6a01691325d7a84a80efdf4fb2d5e2a6f242669b554527b2b9bf76bcec9c6c4b3a2e4f6123fe8eca99f97bc5a6a232621",
        "rewardAddress": "stake_test1urkes24fuamcu45x3akgkpns5rltr09as4kapzzaz3astrqg76txx"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "9ff0bd32ffc96db024190d05cb0a0521502dab75e0c0d69d0a712a21957c377b17850bc54e3c6cd5a5701b16a9894748a9c0cfe11909a88fe08a6ca12fbd2521",
        "rewardAddress": "stake_test1urzgr05fckvz0lml6lexml93r6d0804npnzf40ws77lx8yq4xlnjy"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "e038b7c206de88e45b322af833f6b82c7fbcd5e93c90b1053d548747e78d085febcb88d07aaf1d89eb5ba8e506ffcef53a580cae0aecbe14206aa71d55fd4f6a",
        "rewardAddress": "stake_test1ur4hk6z3rctg3x62zq5l3f2kslzpplmt4eauyywwrx07w9g7yd3mx"
      }
    ]
  },
  {
    "id": "carol",
    "name": "Carol",
    "color": "#efb38c",
    "description": "Enterprise addresses: funds with no stake part, one hidden at enterprise index 33.",
    "accountsInUse": 1,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "0f64863b11d0a8a836543dbfd1c8c6b8d3127b237d7c561e74bcbb68305cf0ff8296b1990fc2734601d7c5756901213eb20a98e9aede26ea97b8673d77b401de",
        "rewardAddress": "stake_test1uzmv7t9m8gk8cfxumwz8q64uecvlhwx3ptd0l9v5s6lrh6qdj4yak"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "674e5f5cd0cba19100b74dbb71d527d1269ba0d61c6523f8817a588792864fea4659a309c6628ce5b575e8684eed7d8dfc36b5fbcf6910f43d878a3ea59853ec",
        "rewardAddress": "stake_test1urjdse5p5ffasgmsln8z476l0dghchc3kgre2crwgfykxrc0tutw6"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "1f02dc987299508eeb5336051e94ec11655b8f62ee14d6e85e609e5ce660237d76309ad5ba2c39105ac8e1649636000cd59fffd188e68aea504a9d68e201d51b",
        "rewardAddress": "stake_test1uz9ay9sgk8mdqqjfut8cgevh4us82egp0s6w6t2u8xkqynceflc3c"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "d3d325c568a17e607b849c1adc12c72a7219956e6b48d7ba652371ab5e9e3781f6179dff59eb29e20b65d6d2bc929046097adb2cee6001479de2110937852fed",
        "rewardAddress": "stake_test1ur0cwxlsak7zsgclm3rv3rarrksm4x4rwphv9d8dqut9fkqzlx08v"
      }
    ]
  },
  {
    "id": "dave",
    "name": "Dave",
    "color": "#c6a4f2",
    "description": "Brand new: nothing on chain yet.",
    "accountsInUse": 1,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "6fc0e803396d2e445015581bf240aa69359712a41207e6dece47feba67863ebaa16732f56d81d5b932ca66410c4f1ff1f3f9e68b150baace323419b1f9930697",
        "rewardAddress": "stake_test1upl6h0fzptdd2z80a9ng4xtqz80n7fgvgsc6z5j06vkkvzqy6v5mn"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "26f6848c7899b15fc879e8a4d004f1374f0ece299fb2ff093e241fd881a67c0849e159a001d7553f72cdcf537f5c135268caab432cc02223abed24a8a7e80f86",
        "rewardAddress": "stake_test1upjgvur5q5k2kafpl9pledma9jh3yseqnt755y3w9lfsg9gk54s2z"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "1e800effb54d5873bfcb0412520519d6491d3beae8a98a5c49c9c8acbd8eedf6cb40b908750d778658e0f63e1ad746f0fbfb86815e2abe4fa7737938d2d75497",
        "rewardAddress": "stake_test1uzssevrht7jt0spt3k2q0q9mr0gsr8u6uzkplmzzcwe5raqyrnxl0"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "da952af204686ba90478ab47a645d7b5cdcfad66a97b59ce3342966c2be5cfb39d94b267ecf8ef1d35bdc9bc486bc7a7cd1f56b4c5b90c358522f17c2ede6d6b",
        "rewardAddress": "stake_test1uq8qeumvptfyarsn70540jpgq4sx6tzkvcn4wxxu4fl0s6skkznnk"
      }
    ]
  },
  {
    "id": "erin",
    "name": "Erin",
    "color": "#f08a9c",
    "description": "Four stake accounts in four pools, and the gap-limit edge cases: gaps of 19 and 20, a used-then-emptied address.",
    "accountsInUse": 4,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "f059eb8281dc346249c2e57c772a9c48dfd7e087b7d3a66e73a458a79a13c43a9d95c0928c4e72fa2a5b839a1bc76f755ea1e763c74062858c3ef855cd3edf98",
        "rewardAddress": "stake_test1uqyp0rmelsv5syxt384kt84m4zwhmqsa3es8r97wz2d700cack88r"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "1a6ea36beeebb05c93bc143078a7b3b9d074effb9d25d07b0d72f213226207011f7066207d3e6ed4ca99285311bd27cd6ef8e8ad98828fdfe273df2e89d147ae",
        "rewardAddress": "stake_test1upm8d2w3403y5qntm2yjn50jmdquz2kvkdwe4w3arc3t5wqkhf3dr"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "aa76b1e9259e31c77f9689f717c3a1b65582d092cd37a2e9aedfa8a15e434850b04f2e79411695e367204e509cda58f13568e283c33ceded5ac2300ba30906fa",
        "rewardAddress": "stake_test1upt6ltg4jk9nk8cvctygllpqw7n5sxlcfl338nawscxjhlguysn00"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "8139fd8242fa0016103843d892ad658ae43066e44dda07a9307888563d9dafbaa0e365fb9fe237041f08b0d8a0a676ff8a0b2baa64fe88806a533ad022c9ba39",
        "rewardAddress": "stake_test1urdw7698hwndnmg2hl4fyypu6x65dwdse6866jt0n0rcpesv4p4rt"
      }
    ]
  },
  {
    "id": "frank",
    "name": "Frank",
    "color": "#e6d27a",
    "description": "Hides funds deep: receive addresses 50 and 99, change 75, enterprise 99.",
    "accountsInUse": 1,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "cee3f2bae996fab4c89ff05888e6b6b7967f6e5c29f306bb9b88fb1a7cee7ea1d8ce5b5dc006d7a59d897074fd3e9b2a01b61bd84ee6c26815637328abe8f412",
        "rewardAddress": "stake_test1ur8zv5wfsc3wu965qcscq8zhkfd9708gjfj4gl6yk0gp49grfxvdj"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "c09065b63f47308ed6c41797daf93862db7420cbdebb3e892fa5bd550147e5a7dd8a68a187e8c947922a90e9727fbbd1c7ef1a56c43e304e90c739fb5cfec6dd",
        "rewardAddress": "stake_test1uznfjm7gxtynmgl5yzl22x5awyfupxqsp6hdz38rhjyu5dc9hp4yw"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "27a825c10d19c929da700f7724dac09fc36a3a809d57a8ad8da53676660a9abf3c61bcc0bb2fa12582d9ef15fdcd277d97a476d97c4fb61335e6132d77aa51fd",
        "rewardAddress": "stake_test1upqecdmmjm57q8gkxx33u8c0etfqpcexqf8qrj5k52vq93ssc5wzu"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "fad95b3154be8b3a2ee48efb26b1b83325dde75783b3cbd200dcfaff6bd1b110dc9f1d643ab3a3c086e9f8f7de9ca4797944706223f3d4c2eaf1e0e260ec56a9",
        "rewardAddress": "stake_test1uqlhawdfmc0yvuylww5w9aut4stcgjp979qt93su3y9fp2g7p46lf"
      }
    ]
  },
  {
    "id": "grace",
    "name": "Grace",
    "color": "#9fd8ff",
    "description": "Freelancer: paid by several people in ada and DRIP over two weeks; pays rent weekly; savings in account 1.",
    "accountsInUse": 2,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "13a98515a648e293efdc855b429ea13efa2e610cdae6e919fa795725a551bb61d59924ee70c0dee5834b30c87085758fc463c6da3ec705d96360903233dca516",
        "rewardAddress": "stake_test1upynltjghn9mrz4sjrm7z9ftgac65y7cwunhjmryp07sqcsd99mj2"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "1502e09698af7e401cb27902f5636fed47e45adade27fb6f1b431360d4f9d7d452192a0bffab161a458850fd5964fc4a161d69f62470f1eb358571b511a1ebee",
        "rewardAddress": "stake_test1uphc60k0dap2yn425mqqx07tg3p4jdjhqmr76ug084fn2wght2m9v"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "46f22fb92db31541aaaa837a073529b0c1a4a02f274d4130a84efe6d3ff8827982096928992f28b1e81f984f64a5e785a0d0d17c68e8a0b10cd7346e6b8a4da7",
        "rewardAddress": "stake_test1uqr9yd75gn47hafk6pk0yyc2h3re2nnut8q8xxvlhfknw5sh6yhu4"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "1098145ed3217b16009838492a88ed643064a619d2da691573e0ddf594271688541e58501576b542e2bf67d1d94f0789d16b5a18cbc360b9823adef1f1f72489",
        "rewardAddress": "stake_test1uqcymanvafmys5y32lrevffenwq9fy609c7num02t3psgasu2tzs2"
      }
    ]
  },
  {
    "id": "heidi",
    "name": "Heidi",
    "color": "#ff9fc6",
    "description": "Café: many small payments coming in, a daily float, a weekly sweep to the supplier.",
    "accountsInUse": 1,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "96cc8bd2b2e9b197c848f67b94c0b80524c973219a5b01dedb86f7a0eba61e25067447de781cf9fd78ca1e3322342ffff21224039996c2c40ef979ddd4fbe4af",
        "rewardAddress": "stake_test1upjy4lmarzlzqq0358ddn3m9h90hv5295k2ydfmjmc8a5mcg96sz5"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "e7924305a2bf447e3f8f5e3e85742fa2787c2be9514d448c15e91cf0fd6b5323a20a500d4d7a54cd23f11447b8ea0e3124b6f49f50ef8155b5031a1acceb9894",
        "rewardAddress": "stake_test1up9d776m07yul66hysc8hm3s4g7e0uy99q5qatcl73jgzccfy3yhl"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "870f35e2ef7a098d1bb376b8f17fc1ff1bed9177cd0f4009f88bbe02b4c6c107095eb77e743d02458e17e7f269f7fcb1945109fa8f408bb66fbf1abb66e3fb62",
        "rewardAddress": "stake_test1uz603y5290j5yvphrcsx6wraje6ljv4xh6qt64rdp53nrdcftk2cv"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "23a405199b899fc43602905d6d526450d2bffbf07474a436b1d8d598d0c4371b0bf95cce1290057df3bf043bc8197db378c8757b009ecc3b5c58f15515dcf783",
        "rewardAddress": "stake_test1uzdps9pthddaae3c6cgaa9sz8negtsqapgxm8kllypl547cf4xawu"
      }
    ]
  },
  {
    "id": "ivan",
    "name": "Ivan",
    "color": "#b6e37a",
    "description": "Token trader: minted his own IVN token, trades DRIP, PLOT and IVN with the others.",
    "accountsInUse": 1,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "f91b080bcfdc09e4875354e8a53617a7143ec877a1714fb2d523b1c2a95967443a4d27641a367eec09b306c000975fc55a61513acb9f0329911e2825a28baa03",
        "rewardAddress": "stake_test1uq3tk8ey7ez9tnf32eret00y293mwvmegcfzra9tt9a4glc8t0jz8"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "6dfda16da807f35296363ed3da935917ca8998a01c4270277f846bc40e0a938c02e066ed48021a6410ab3aab1ed6f5257c16940f6ca06bab49d3d39b75d9d9c6",
        "rewardAddress": "stake_test1uryf6lgg2razmcppa35uhz23axmqf4w3543z7705akpaudqnzd9ds"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "80ee26e46a8b0c178682567f664c6ff97d696a672dfe16801775bcc3ee859a3549404e8d9ba233518538ac60a87603c8abd01fd22e45648010f5a88f0bdf75a4",
        "rewardAddress": "stake_test1upm6gy0g95332zku7ehdaa67s5hfhew2ks6vztm5welt7nc4c6eky"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "47e279fcd005b5ac6858b5b66b10e979169de333e696fd4fabb0083b1edca351dcf0c93dee3d7f444b055bd7faa0be014b8218e95ffdbd9a1fe556d568517d2f",
        "rewardAddress": "stake_test1urtmvyszy2jn47xsxu2x3c38dy5khly7ej99c6zgvlm8whqh37z8l"
      }
    ]
  },
  {
    "id": "judy",
    "name": "Judy",
    "color": "#d0b3ff",
    "description": "Saver: a cold wallet that only receives, on enterprise addresses, once a week.",
    "accountsInUse": 2,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "92bc59e1698dec3d805f265f63c618095c5151a1dabc9e0392abf2fd7347055ed30d14cd3c5725ebbf1a85f08d8e1951187ce0c6e726edefadb143e7f9e33b5e",
        "rewardAddress": "stake_test1uzslumlvuw0teg2yyh26jdd2aagld4qgu8axedf0hmymuygfrshcn"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "880b23755c777a95c4511feb40961bc16481c0efab51c3b7e7388ab224fdda02730a7358be64d4f24d240d24642a6fb86dce3d01d278cd8294eb2e25ba2f5fc9",
        "rewardAddress": "stake_test1uqx6r7cmtn78jzvgxfaqsdzwx54cp7m05r8evj26zxrej3cm0ckrt"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "d994372676da0121e1c5f05146f7075e32fba033e1357bacdc4f8c493a037b159ba5d48150c4ac1644cbf337f00e436aa80805c3855212328ed2f5b6934685d4",
        "rewardAddress": "stake_test1uzw76naj05mevgnxknscpvym467dffa0vfwzrtpdplc5ylc9w0g2e"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "744a0e7940b76693b97a59436b375d0f47a6c59114e5e4649fd3896dde44b2008f25ef50f19abb3b0ab76d80b5ffed0683e475a14a26e7ada28b50c2296ceaf1",
        "rewardAddress": "stake_test1upewfdewxvns3wpmlc3c25kxt3k25wn4xtl9hz40dm0nf3sl78785"
      }
    ]
  }
];
