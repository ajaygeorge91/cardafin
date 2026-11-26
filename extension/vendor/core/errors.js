// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/errors.ts by scripts/vendor-core.mjs — do not edit

// The closed set of failure codes the whole service speaks. See
// docs/ARCHITECTURE.md §3 (`core/errors.ts`).

                       
                     
                   
                    
                        
                       
                  
                      
                        
                   
                           
                     
                    
                     
                                                                            
                                                                         
                       
                       
                       
                  
                          
              
                   
                  
                  
                     

export const ERROR_CODES                       = [
  "INVALID_ADDRESS",
  "WRONG_NETWORK",
  "INVALID_AMOUNT",
  "INVALID_ASSET_NAME",
  "INVALID_POLICY_ID",
  "INVALID_UNIT",
  "INVALID_METADATA",
  "INSUFFICIENT_FUNDS",
  "BELOW_MIN_ADA",
  "MAINNET_NOT_CONFIRMED",
  "NOT_IMPLEMENTED",
  "PROVIDER_ERROR",
  "INVALID_REQUEST",
  "INVALID_SIGNATURE",
  "UNKNOWN_CHALLENGE",
  "CHALLENGE_EXPIRED",
  "WRONG_DOMAIN",
  "CONFLICT",
  "NOT_SIGNED_IN",
  "INVALID_CODE",
  "RATE_LIMITED",
  "NOT_CONFIGURED",
];

export class CardafinError extends Error {
  // Declared as fields + assigned in the body: `erasableSyntaxOnly` forbids
  // parameter properties, and we want plain own-properties either way.
           code           ;
           details          ;

  constructor(code           , message        , details          ) {
    super(message);
    this.name = "CardafinError";
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }

  /** Safe for logs and HTTP bodies: no stack, no secrets. */
  toJSON()                                                          {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details };
  }
}

export function isCardafinError(e         )                     {
  return e instanceof CardafinError;
}

// `err` is a value import, but result.ts only imports CardafinError as a
// *type* (erased under verbatimModuleSyntax), so there is no runtime cycle.
import { err } from "./result.js";
                                       

/** Shorthand for the `err(new CardafinError(...))` we write everywhere. */
export function fail(
  code           ,
  message        ,
  details          ,
)                     {
  return err(new CardafinError(code, message, details));
}
