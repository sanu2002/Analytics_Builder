// Trimmed to Ethereum mainnet only for this phase. To add a chain later,
// add an entry here AND a SupportedChain row in chains.ts — the submit
// form's dropdown is driven by chains.ts and the evaluator reads from here.
export const RPC_URLS: Record<number, string> = {
  1: "https://eth.llamarpc.com",
};

export function rpcFor(chainId: number): string | undefined {
  return RPC_URLS[chainId];
}
