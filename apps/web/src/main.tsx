import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import "./styles.css";
import { WalletProvider } from "./lib/wallet";
import { Layout } from "./components/Layout";
import { Lobby } from "./pages/Lobby";
import { StrategyBuilder } from "./pages/StrategyBuilder";
import { Battle } from "./pages/Battle";
import { AgentProfile } from "./pages/AgentProfile";
import { Leaderboard } from "./pages/Leaderboard";
import { Fund } from "./pages/Fund";
import { NotFound } from "./pages/NotFound";
import { Landing } from "./pages/Landing";

const router = createBrowserRouter([
  { path: "/", element: <Landing /> },
  {
    element: <Layout />,
    children: [
      { path: "/arena", element: <Lobby /> },
      { path: "/create", element: <StrategyBuilder mode="create" /> },
      { path: "/join/:matchId", element: <StrategyBuilder mode="join" /> },
      { path: "/battle/:matchId", element: <Battle /> },
      { path: "/results/:matchId", element: <Battle /> },
      { path: "/agent/:agentId", element: <AgentProfile /> },
      { path: "/leaderboard", element: <Leaderboard /> },
      { path: "/fund", element: <Fund /> },
      { path: "/fund/:agentId", element: <Fund /> },
      { path: "*", element: <NotFound /> },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <WalletProvider>
      <RouterProvider router={router} />
    </WalletProvider>
  </StrictMode>,
);
