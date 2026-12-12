import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { LandingPage } from './pages/LandingPage';
import { OpsPage } from './pages/OpsPage';
import { RoomPage } from './pages/RoomPage';
import { SummaryPage } from './pages/SummaryPage';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/ops" element={<OpsPage />} />
        <Route path="/rooms/:roomId" element={<RoomPage />} />
        <Route path="/rooms/:roomId/summary" element={<SummaryPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
