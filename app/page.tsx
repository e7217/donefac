'use client';
import Workspace from '../src/Workspace';
import { AuthGate } from '../src/features/AuthGate';
export default function Home() {
  return <AuthGate>{(session, signOut) => <Workspace session={session} onSignOut={signOut} />}</AuthGate>;
}
