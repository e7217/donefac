import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Workspace from '../src/Workspace';
import { AuthGate } from '../src/features/AuthGate';
import '../app/globals.css';

const root = document.getElementById('root');
if (!root) throw new Error('Donefac root element is missing.');

createRoot(root).render(
  <StrictMode>
    <AuthGate>{(session, signOut) => <Workspace environmentLabel="파일럿 환경" session={session} onSignOut={signOut} />}</AuthGate>
  </StrictMode>,
);
