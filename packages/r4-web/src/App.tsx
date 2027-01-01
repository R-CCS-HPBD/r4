import type { ReactNode } from "react";
import { Navigate, Routes, Route } from "react-router-dom";
import { useAuth } from "./auth";
import { Layout } from "./components/Layout";
import { Shell } from "./components/Shell";
import { DEMO_MODE } from "./demo-mode";
import { Overview } from "./views/Overview";
import { Report } from "./views/Report";
import { Artifacts } from "./views/Artifacts";
import { Graph } from "./views/Graph";
import { Timeline } from "./views/Timeline";
import { Models } from "./views/Models";
import { Jobs } from "./views/Jobs";
import { Endpoints } from "./views/Endpoints";
import { Assets } from "./views/Assets";
import { Media } from "./views/Media";
import { MediaReview } from "./views/MediaReview";
import { LocalInput } from "./views/LocalInput";
import { Publications } from "./views/Publications";
import { Sessions } from "./views/Sessions";
import { Home } from "./views/Home";
import { NotAvailable, NotFound, SignedIn } from "./views/NotFound";
import { DemoNotice, SIGNED_IN_PATH } from "./components/SessionNotice";

/**
 * One of the four pages whose figures are examples. A demo build shows it
 * under a notice that says so; any other build shows no example figures
 * (README, "View honesty contract").
 */
function demoOnly(view: ReactNode, fallback: ReactNode): ReactNode {
  if (!DEMO_MODE) return fallback;
  return (
    <>
      <DemoNotice />
      {view}
    </>
  );
}

function App() {
  const { status } = useAuth();

  if (status === "loading") {
    return <Shell title="R4 Console">Loading...</Shell>;
  }

  return (
    <Layout>
      <Routes>
        <Route path="/" element={demoOnly(<Overview />, <Home />)} />
        <Route path="/report" element={demoOnly(<Report />, <NotAvailable page="Report" />)} />
        <Route path="/artifacts" element={demoOnly(<Artifacts />, <NotAvailable page="Artifacts" />)} />
        <Route path="/graph" element={<Graph />} />
        <Route path="/models" element={<Models />} />
        <Route path="/jobs" element={<Jobs />} />
        <Route path="/endpoints" element={<Endpoints />} />
        <Route path="/assets" element={<Assets />} />
        <Route path="/media" element={<Media />} />
        {/* The nav calls the page Workflows; its address stays /media. */}
        <Route path="/workflows" element={<Navigate to="/media" replace />} />
        <Route path="/media/review" element={<MediaReview />} />
        <Route path="/local-input" element={<LocalInput />} />
        <Route path="/publications" element={<Publications />} />
        <Route path="/sessions" element={<Sessions />} />
        <Route path="/timeline" element={demoOnly(<Timeline />, <NotAvailable page="Timeline" />)} />
        {/* Where signing in again, in a new tab, comes back to (SessionNotice). */}
        <Route path={SIGNED_IN_PATH} element={<SignedIn />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Layout>
  );
}

export { App };
