import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createWalletClient, custom, getAddress, type Address, type EIP1193Provider, type WalletClient } from "viem";
import { getChain } from "@dna/sdk";
import { ADD_CHAIN_PARAMS, CHAIN_ID } from "./config";
import { readWalletStatus, type WalletStatus } from "./chain";

/**
 * Injected-wallet connection only (Binance Web3 Wallet extension, MetaMask, any EIP-1193
 * provider). Wallets are discovered through EIP-6963 announcements with `window.ethereum` as a
 * fallback. Nothing is persisted: no stored sessions, no auto-reconnect, no WalletConnect/QR.
 */

interface InjectedWallet {
  id: string;
  name: string;
  icon?: string;
  provider: EIP1193Provider;
}

interface Eip6963Detail {
  info: { uuid: string; name: string; icon: string; rdns: string };
  provider: EIP1193Provider;
}

declare global {
  interface Window {
    ethereum?: EIP1193Provider & { isMetaMask?: boolean; isBinance?: boolean };
  }
}

interface WalletCtx {
  wallets: InjectedWallet[];
  address: Address | null;
  chainId: number | null;
  wrongChain: boolean;
  connecting: boolean;
  error: string | null;
  connect: (w?: InjectedWallet) => Promise<void>;
  disconnect: () => void;
  switchChain: () => Promise<void>;
  /** Ensures the wallet is on chain 97 and returns a client bound to the account. */
  getWalletClient: () => Promise<WalletClient & { account: { address: Address } }>;
  status: WalletStatus | null;
  statusLoading: boolean;
  statusError: string | null;
  refreshStatus: () => Promise<void>;
}

const Ctx = createContext<WalletCtx | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [wallets, setWallets] = useState<InjectedWallet[]>([]);
  const [active, setActive] = useState<InjectedWallet | null>(null);
  const [address, setAddress] = useState<Address | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<WalletStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const addrRef = useRef<Address | null>(null);
  addrRef.current = address;

  // EIP-6963 discovery.
  useEffect(() => {
    const found = new Map<string, InjectedWallet>();
    const onAnnounce = (e: Event) => {
      const d = (e as CustomEvent<Eip6963Detail>).detail;
      if (!d?.provider || !d.info) return;
      found.set(d.info.uuid, { id: d.info.rdns || d.info.uuid, name: d.info.name, icon: d.info.icon, provider: d.provider });
      setWallets([...found.values()]);
    };
    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    const t = setTimeout(() => {
      if (found.size === 0 && window.ethereum) {
        const name = window.ethereum.isBinance ? "Binance Web3 Wallet" : window.ethereum.isMetaMask ? "MetaMask" : "Browser wallet";
        setWallets([{ id: "injected", name, provider: window.ethereum }]);
      }
    }, 400);
    return () => {
      window.removeEventListener("eip6963:announceProvider", onAnnounce);
      clearTimeout(t);
    };
  }, []);

  const refreshStatus = useCallback(async () => {
    const a = addrRef.current;
    if (!a) return;
    setStatusLoading(true);
    try {
      const s = await readWalletStatus(a);
      if (addrRef.current === a) {
        setStatus(s);
        setStatusError(null);
      }
    } catch (e) {
      setStatusError(e instanceof Error ? e.message.split("\n")[0]! : "Could not read wallet status from BSC testnet");
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    setStatus(null);
    if (address) void refreshStatus();
  }, [address, refreshStatus]);

  // Provider events.
  useEffect(() => {
    if (!active) return;
    const p = active.provider;
    const onAccounts = (accs: string[]) => setAddress(accs[0] ? getAddress(accs[0]) : null);
    const onChain = (id: string) => setChainId(Number(id));
    p.on("accountsChanged", onAccounts as never);
    p.on("chainChanged", onChain as never);
    return () => {
      p.removeListener("accountsChanged", onAccounts as never);
      p.removeListener("chainChanged", onChain as never);
    };
  }, [active]);

  const switchChain = useCallback(async () => {
    if (!active) throw new Error("Connect a wallet first");
    const p = active.provider;
    try {
      await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: ADD_CHAIN_PARAMS.chainId }] });
    } catch (e) {
      const code = (e as { code?: number; data?: { originalError?: { code?: number } } }).code ?? (e as { data?: { originalError?: { code?: number } } }).data?.originalError?.code;
      if (code === 4902 || code === -32603) {
        await p.request({ method: "wallet_addEthereumChain", params: [ADD_CHAIN_PARAMS] });
      } else {
        throw e;
      }
    }
    const id = (await p.request({ method: "eth_chainId" })) as string;
    setChainId(Number(id));
  }, [active]);

  const connect = useCallback(
    async (w?: InjectedWallet) => {
      const target = w ?? wallets[0];
      setError(null);
      if (!target) {
        setError("No browser wallet found. Install the Binance Web3 Wallet extension or MetaMask.");
        return;
      }
      setConnecting(true);
      try {
        const accs = (await target.provider.request({ method: "eth_requestAccounts" })) as string[];
        if (!accs[0]) throw new Error("The wallet returned no account");
        const id = (await target.provider.request({ method: "eth_chainId" })) as string;
        setActive(target);
        setChainId(Number(id));
        setAddress(getAddress(accs[0]));
      } catch (e) {
        setError(walletErrorText(e));
      } finally {
        setConnecting(false);
      }
    },
    [wallets],
  );

  const disconnect = useCallback(() => {
    setActive(null);
    setAddress(null);
    setChainId(null);
    setStatus(null);
  }, []);

  const getWalletClient = useCallback(async () => {
    if (!active || !address) throw new Error("Connect a wallet first");
    const id = Number((await active.provider.request({ method: "eth_chainId" })) as string);
    if (id !== CHAIN_ID) await switchChain();
    return createWalletClient({ account: address, chain: getChain(CHAIN_ID), transport: custom(active.provider) }) as WalletClient & {
      account: { address: Address };
    };
  }, [active, address, switchChain]);

  const value = useMemo<WalletCtx>(
    () => ({
      wallets,
      address,
      chainId,
      wrongChain: address !== null && chainId !== null && chainId !== CHAIN_ID,
      connecting,
      error,
      connect,
      disconnect,
      switchChain,
      getWalletClient,
      status,
      statusLoading,
      statusError,
      refreshStatus,
    }),
    [wallets, address, chainId, connecting, error, connect, disconnect, switchChain, getWalletClient, status, statusLoading, statusError, refreshStatus],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useWallet outside WalletProvider");
  return c;
}

export function walletErrorText(e: unknown): string {
  const code = (e as { code?: number }).code;
  if (code === 4001) return "You rejected the request in your wallet.";
  if (code === -32002) return "A wallet request is already pending. Open your wallet extension.";
  return e instanceof Error ? e.message.split("\n")[0]! : String(e);
}
