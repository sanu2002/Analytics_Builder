// Public RPC endpoints for the chains in SUPPORTED_CHAINS. To add a chain,
// add a row here AND a SupportedChain entry in chains.ts — the submit form's
// dropdown reads chains.ts, the evaluator reads here.
//
// All five chains have Multicall3 deployed at the same canonical address
// (0xcA11bde05977b3631167028862bE2a173976CA11), which is what enables our
// generic batched-read evaluator.
export const RPC_URLS: Record<number, string> = {
  1: "https://eth.llamarpc.com",
  8453: "https://mainnet.base.org",
  137: "https://polygon-rpc.com",
  11155111: "https://ethereum-sepolia.publicnode.com",
  84532: "https://sepolia.base.org",
};

export function rpcFor(chainId: number): string | undefined {
  return RPC_URLS[chainId];
}
