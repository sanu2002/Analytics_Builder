export type SupportedChain = {
  id: number;
  name: string;
  short: string;
  testnet?: boolean;
  // Etherscan v2 uses one key across all chains, addressed by `chainid`.
  etherscan?: { explorer: string };
};

// Focused chain list for this phase: Ethereum + Base + Polygon mainnets,
// plus Sepolia + Base Sepolia for testnet deploys of brand-new protocols.
// Multicall3 (0xcA11bde05977b3631167028862bE2a173976CA11) is deployed at the
// same address on all of these.
export const SUPPORTED_CHAINS: SupportedChain[] = [
  { id: 1, name: "Ethereum", short: "ETH", etherscan: { explorer: "https://etherscan.io" } },
  { id: 8453, name: "Base", short: "BASE", etherscan: { explorer: "https://basescan.org" } },
  { id: 137, name: "Polygon", short: "POL", etherscan: { explorer: "https://polygonscan.com" } },
  { id: 11155111, name: "Sepolia", short: "SEP", testnet: true, etherscan: { explorer: "https://sepolia.etherscan.io" } },
  { id: 84532, name: "Base Sepolia", short: "BASE-SEP", testnet: true, etherscan: { explorer: "https://sepolia.basescan.org" } },
];

export const ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;
