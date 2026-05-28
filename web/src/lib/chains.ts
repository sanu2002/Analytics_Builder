export type SupportedChain = {
  id: number;
  name: string;
  short: string;
  testnet?: boolean;
};

// Trimmed to Ethereum mainnet only for this phase — focus is end-to-end
// live reads against canonical mainnet protocol deployments (Aave V3).
// Other chains will be re-added in a later phase once the lending-evaluator
// flow is stable.
export const SUPPORTED_CHAINS: SupportedChain[] = [
  { id: 1, name: "Ethereum", short: "ETH" },
];

export const ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;
