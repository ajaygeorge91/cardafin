// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/types.ts by scripts/vendor-core.mjs — do not edit

// Shared data shapes that core owns but several modules (and, from step 3,
// `src/ports`) need. Kept separate from assets.ts to avoid import cycles.

                                          

/**
 * An unspent transaction output. Core defines it because `sumUtxoAssets` and
 * the planners reason about it; `ports/chain.ts` re-exports this exact type
 * rather than declaring its own.
 */
                    
                 
                      
                  
                 
  

/** Stable key for a UTxO: "<txHash>#<outputIndex>". */
export function utxoRef(u      )         {
  return `${u.txHash}#${u.outputIndex}`;
}
