import { ethers } from "ethers";

// Multicall3 is deployed at the same address on every major EVM chain.
// https://github.com/mds1/multicall
export const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11";

const MULTICALL3_ABI = [
  "function aggregate3((address target, bool allowFailure, bytes callData)[] calls) public payable returns ((bool success, bytes returnData)[] returnData)",
] as const;

export type MulticallCall = {
  target: string;
  iface: ethers.Interface;
  fn: string;
  args: readonly unknown[];
  // Allow individual call failure without aborting the batch.
  allowFailure?: boolean;
};

export type MulticallResult<T = unknown> =
  | { success: true; value: T }
  | { success: false; error: string };

/**
 * Execute a batch of read-only contract calls in a single RPC round-trip.
 *
 * Each call is encoded via the call site's own ethers.Interface, sent as
 * Multicall3.aggregate3, then individually decoded. Failures on individual
 * calls (`allowFailure: true`, the default) come back as { success: false }
 * rather than throwing.
 *
 * @example
 *   const iface = new ethers.Interface(POOL_DATA_PROVIDER_ABI);
 *   const results = await multicall(provider, assets.map(a => ({
 *     target: POOL_DATA_PROVIDER_ADDRESS,
 *     iface, fn: "getReserveData", args: [a],
 *   })));
 */
export async function multicall<T = unknown>(
  provider: ethers.Provider,
  calls: MulticallCall[]
): Promise<MulticallResult<T>[]> {
  if (calls.length === 0) return [];

  const mc = new ethers.Contract(MULTICALL3_ADDRESS, MULTICALL3_ABI, provider);

  const encoded = calls.map((c) => ({
    target: c.target,
    allowFailure: c.allowFailure ?? true,
    callData: c.iface.encodeFunctionData(c.fn, c.args),
  }));

  const raw: { success: boolean; returnData: string }[] = await mc.aggregate3(
    encoded
  );

  return raw.map((r, i) => {
    const call = calls[i];
    if (!r.success) {
      return { success: false, error: "call reverted" };
    }
    try {
      const decoded = call.iface.decodeFunctionResult(call.fn, r.returnData);
      // ethers v6 returns a Result with a single field for single-output
      // functions, and an array-like for multi-output. Pass it through.
      const value = (decoded.length === 1 ? decoded[0] : decoded) as T;
      return { success: true, value };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });
}
