// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/cip1852.ts by scripts/vendor-core.mjs — do not edit

// CIP-1852 addresses from an account's public key. Path maths and address
// building only — the curve work is in bip32.ts.
//
//   m / 1852' / 1815' / account' / role / index
//     role 0 external (receive), 1 internal (change), 2 staking (index 0)
//
// From the account key, every address kind of the account:
//   base       payment key (role, index) + the stake key   — CIP-19 type 0
//   enterprise payment key (role, index), no stake part     — CIP-19 type 6
//   reward     the stake key                                 — CIP-19 type 14

import { encodeBaseAddress, encodeEnterpriseAddress, encodeRewardAddress } from "./address.js";
import { bytesToHex } from "./assets.js";
                                                 
import { derivePublicChild, HARDENED } from "./bip32.js";
import { blake2b224 } from "./blake2b.js";

export const PURPOSE = 1852;
export const COIN_TYPE = 1815;
export const ROLES = { external: 0, internal: 1, staking: 2 }         ;
                                                  
                                                

/** The largest index a soft step can take. */
export const MAX_SOFT_INDEX = HARDENED - 1;

export function accountPath(account        )         {
  return `m/${PURPOSE}'/${COIN_TYPE}'/${account}'`;
}

export function keyPath(account        , role                         , index        )         {
  return `${accountPath(account)}/${ROLES[role]}/${index}`;
}

function unwrap(r                                                           )         {
  if (!r.ok) throw r.error;
  return r.value;
}

                              
                    
                
                    
                  
               
                                              
                         
  

/**
 * One account's addresses, derived on demand and cached: derivation is the
 * expensive part (about a millisecond a key), and the same 100 keys serve
 * both the base and the enterprise address at each index.
 */
export class AccountAddresses {
           account        ;
           networkId       ;
           stakeKeyHash        ;
           rewardAddress        ;
           #roles                                     ;
           #hashes = new Map                ();

  constructor(accountKey                , account        , networkId       ) {
    this.account = account;
    this.networkId = networkId;
    this.#roles = {
      external: derivePublicChild(accountKey, ROLES.external),
      internal: derivePublicChild(accountKey, ROLES.internal),
    };
    const stakeKey = derivePublicChild(derivePublicChild(accountKey, ROLES.staking), 0).publicKey;
    this.stakeKeyHash = bytesToHex(blake2b224(stakeKey));
    this.rewardAddress = unwrap(encodeRewardAddress(networkId, this.stakeKeyHash));
  }

  paymentKeyHash(role             , index        )         {
    const id = `${role}/${index}`;
    let hash = this.#hashes.get(id);
    if (hash === undefined) {
      hash = bytesToHex(blake2b224(derivePublicChild(this.#roles[role], index).publicKey));
      this.#hashes.set(id, hash);
    }
    return hash;
  }

  address(kind             , role             , index        )                 {
    const paymentKeyHash = this.paymentKeyHash(role, index);
    const address =
      kind === "base"
        ? unwrap(encodeBaseAddress(this.networkId, paymentKeyHash, this.stakeKeyHash))
        : unwrap(encodeEnterpriseAddress(this.networkId, paymentKeyHash));
    return { role, index, kind, address, path: keyPath(this.account, role, index), paymentKeyHash };
  }

  /** Addresses `from` … `to - 1` of one kind and role. */
  range(kind             , role             , from        , to        )                   {
    const out                   = [];
    for (let i = from; i < to; i++) out.push(this.address(kind, role, i));
    return out;
  }
}
