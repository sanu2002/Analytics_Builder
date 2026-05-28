// Minimal Aave V3 ABIs for the canonical Ethereum mainnet deployment.
// We ship just the function fragments the evaluator calls — there is no
// need for the full ABIs and they would bloat the bundle.
//
// References:
// - Pool:                 https://etherscan.io/address/0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2
// - PoolAddressesProvider:https://etherscan.io/address/0x2f39d218133AFaB8F2B819B1066c7E434Ad94E9e
// - AaveOracle:           https://etherscan.io/address/0x54586bE62E3c3580375aE3723C145253060Ca0C2
// - PoolDataProvider:     https://etherscan.io/address/0x41393e5e337606dc3821075Af65AeE84D7688CBD

// Canonical mainnet addresses (lowercased for comparison).
export const AAVE_V3_MAINNET = {
  Pool: "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2",
  PoolAddressesProvider: "0x2f39d218133afab8f2b819b1066c7e434ad94e9e",
  PoolDataProvider: "0x41393e5e337606dc3821075af65aee84d7688cbd",
  AaveOracle: "0x54586be62e3c3580375ae3723c145253060ca0c2",
  ACLManager: "0xc2aacf6553d20d1e9d78e365aaba8032af9c85b0",
} as const;

export type AaveV3Role = keyof typeof AAVE_V3_MAINNET;

export function aaveRoleForAddress(addr: string): AaveV3Role | undefined {
  const lower = addr.toLowerCase();
  for (const [role, a] of Object.entries(AAVE_V3_MAINNET)) {
    if (a === lower) return role as AaveV3Role;
  }
  return undefined;
}

// ─── Pool ───────────────────────────────────────────────────────────────────
// We need getReservesList() and the price/oracle source resolution lives in
// PoolAddressesProvider. Configuration + data live in the lighter
// PoolDataProvider helper (no struct unpacking needed).

export const POOL_ABI = [
  "function getReservesList() external view returns (address[])",
  "function ADDRESSES_PROVIDER() external view returns (address)",
] as const;

// ─── PoolDataProvider ───────────────────────────────────────────────────────
// Returns convenient scalar values rather than the packed ReserveData struct.

export const POOL_DATA_PROVIDER_ABI = [
  "function getAllReservesTokens() external view returns (tuple(string symbol, address tokenAddress)[])",
  "function getReserveTokensAddresses(address asset) external view returns (address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress)",
  "function getReserveData(address asset) external view returns (uint256 unbacked, uint256 accruedToTreasuryScaled, uint256 totalAToken, uint256 totalStableDebt, uint256 totalVariableDebt, uint256 liquidityRate, uint256 variableBorrowRate, uint256 stableBorrowRate, uint256 averageStableBorrowRate, uint256 liquidityIndex, uint256 variableBorrowIndex, uint40 lastUpdateTimestamp)",
  "function getReserveConfigurationData(address asset) external view returns (uint256 decimals, uint256 ltv, uint256 liquidationThreshold, uint256 liquidationBonus, uint256 reserveFactor, bool usageAsCollateralEnabled, bool borrowingEnabled, bool stableBorrowRateEnabled, bool isActive, bool isFrozen)",
  "function getReserveCaps(address asset) external view returns (uint256 borrowCap, uint256 supplyCap)",
  "function getLiquidationProtocolFee(address asset) external view returns (uint256)",
  "function getDebtCeiling(address asset) external view returns (uint256)",
  "function getATokenTotalSupply(address asset) external view returns (uint256)",
  "function getTotalDebt(address asset) external view returns (uint256)",
] as const;

// ─── AaveOracle ─────────────────────────────────────────────────────────────
// Returns USD price with 8 decimals.

export const AAVE_ORACLE_ABI = [
  "function getAssetPrice(address asset) external view returns (uint256)",
  "function getAssetsPrices(address[] assets) external view returns (uint256[])",
  "function getSourceOfAsset(address asset) external view returns (address)",
  "function BASE_CURRENCY_UNIT() external view returns (uint256)",
] as const;

// ─── ERC20 minimal ──────────────────────────────────────────────────────────

export const ERC20_ABI = [
  "function symbol() external view returns (string)",
  "function decimals() external view returns (uint8)",
  "function totalSupply() external view returns (uint256)",
  "function balanceOf(address account) external view returns (uint256)",
] as const;

// ─── Address → ABI registry ─────────────────────────────────────────────────
// Used by the evaluator to construct ethers.Contract when the user uploaded
// a source-only bundle (zero ABIs) but pointed at a canonical address.

const KNOWN_ABIS: Record<string, readonly string[]> = {
  [AAVE_V3_MAINNET.Pool]: POOL_ABI,
  [AAVE_V3_MAINNET.PoolDataProvider]: POOL_DATA_PROVIDER_ABI,
  [AAVE_V3_MAINNET.AaveOracle]: AAVE_ORACLE_ABI,
};

export function knownAbiFor(address: string): readonly string[] | undefined {
  return KNOWN_ABIS[address.toLowerCase()];
}
