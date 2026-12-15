'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { LockKeyhole } from 'lucide-react';
import { useSession, useSetStaffPin, useSignOut } from '@/lib/data/hooks';

/** Signed in, unlocked, and no PIN on the account yet. */
export function useNeedsPin(): boolean {
  const { data: session } = useSession();
  return session?.kind === 'staff' && session.needsPin && !session.locked;
}

/**
 * Compulsory PIN setup, over the admin panel and the till until the account has one.
 *
 * There is no way past it but setting a PIN or signing out. The cover is only the courtesy: the API
 * refuses every other write from an account with no PIN (`blockWritesUntilPinSet`).
 */
export function PinSetup() {
  const needsPin = useNeedsPin();
  const { data: session } = useSession();
  const router = useRouter();
  const setStaffPin = useSetStaffPin();
  const signOut = useSignOut();
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!needsPin) return null;

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{4}$/.test(pin)) {
      setError('The PIN must be exactly 4 digits.');
      return;
    }
    if (pin !== confirm) {
      setError('The PINs don’t match.');
      setConfirm('');
      return;
    }
    setError(null);
    setStaffPin.mutate(pin, {
      onError: (err) => setError(err instanceof Error ? err.message : 'Could not set the PIN.'),
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pin-setup-title"
      className="bg-void text-bone fixed inset-0 z-[3000] flex flex-col items-center overflow-y-auto p-6"
    >
      <form onSubmit={save} className="my-auto grid w-full max-w-[320px] gap-5 text-center">
        <div className="grid justify-items-center gap-2">
          <span className="bg-void-2 mb-2 inline-flex size-12 items-center justify-center rounded-full">
            <LockKeyhole className="text-ember size-5" aria-hidden="true" />
          </span>
          <h2
            id="pin-setup-title"
            className="font-display text-2xl font-extrabold uppercase tracking-tight"
          >
            Set your PIN
          </h2>
          <p className="text-bone/60 text-sm">
            {session?.name ? `${session.name}, choose` : 'Choose'} a 4-digit PIN before you start.
            It is yours alone, and unlocks the screen when you step away.
          </p>
        </div>

        <PinBox id="pin-setup-new" label="New PIN" value={pin} onChange={setPin} autoFocus />
        <PinBox
          id="pin-setup-confirm"
          label="Enter it again"
          value={confirm}
          onChange={setConfirm}
        />

        <p className="text-ember min-h-[1.25rem] text-sm font-semibold" role="alert">
          {error}
        </p>

        <button
          type="submit"
          disabled={setStaffPin.isPending || pin.length < 4 || confirm.length < 4}
          className="bg-red hover:bg-red-deep focus-visible:ring-ember rounded-full px-6 py-3 text-sm font-bold text-white transition-colors focus-visible:outline-none focus-visible:ring-2 disabled:opacity-50"
        >
          {setStaffPin.isPending ? 'Saving…' : 'Save PIN'}
        </button>
        <button
          type="button"
          onClick={() =>
            signOut.mutate(undefined, { onSuccess: () => router.push('/staff-login') })
          }
          disabled={signOut.isPending}
          className="text-bone/60 hover:text-bone text-xs underline underline-offset-2 disabled:opacity-50"
        >
          {signOut.isPending ? 'Signing out…' : 'Sign out instead'}
        </button>
      </form>
    </div>
  );
}

function PinBox({
  id,
  label,
  value,
  onChange,
  autoFocus,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
}) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-bone/70 text-xs font-semibold">
        {label}
      </label>
      <input
        id={id}
        type="password"
        inputMode="numeric"
        maxLength={4}
        autoComplete="off"
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^0-9]/g, ''))}
        className="bg-void-2 text-bone focus-visible:ring-ember tabular w-full rounded-lg border border-white/15 px-4 py-3 text-center text-xl tracking-[0.5em] focus-visible:outline-none focus-visible:ring-2"
      />
    </div>
  );
}
