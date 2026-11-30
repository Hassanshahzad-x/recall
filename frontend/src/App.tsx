import { Navigate, Route, Routes } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { Ask } from "./pages/Ask";
import { Auth } from "./pages/Auth";
import { BriefDetail } from "./pages/BriefDetail";
import { Briefs } from "./pages/Briefs";
import { DocumentDetail } from "./pages/DocumentDetail";
import { Landing } from "./pages/Landing";
import { Library } from "./pages/Library";
import { NotFound } from "./pages/NotFound";
import { Settings } from "./pages/Settings";

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/login" element={<Auth mode="login" />} />
      <Route path="/signup" element={<Auth mode="signup" />} />
      <Route path="/app" element={<AppShell />}>
        <Route index element={<Navigate to="ask" replace />} />
        <Route path="ask/:threadId?" element={<Ask />} />
        <Route path="library" element={<Library />} />
        <Route path="library/:docId" element={<DocumentDetail />} />
        <Route path="briefs" element={<Briefs />} />
        <Route path="briefs/:briefId" element={<BriefDetail />} />
        <Route path="settings" element={<Settings />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
