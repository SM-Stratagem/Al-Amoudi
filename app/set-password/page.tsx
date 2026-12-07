"use client";
import * as React from "react";
import Link from "next/link";
import { Button, Card, TextField } from "@/components/sx";

export default function SetPasswordPage() {
  const [a, setA] = React.useState("");
  const [b, setB] = React.useState("");
  const [done, setDone] = React.useState(false);
  const tooShort = a.length > 0 && a.length < 10;
  const mismatch = b.length > 0 && a !== b;
  return (
    <div className="sx-hero flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <h1 className="mb-4 text-center text-[24px] font-bold tracking-[-0.6px]">Set your password</h1>
        <Card>
          {done ? (
            <p className="text-[13px]">Your password is set. <Link href="/login" className="text-brand-deep underline">Sign in</Link>.</p>
          ) : (
            <form className="flex flex-col gap-3"
              onSubmit={(e) => { e.preventDefault(); if (!tooShort && !mismatch && a) setDone(true); }}>
              <TextField label="New password" type="password" required autoComplete="new-password"
                hint="At least 10 characters." error={tooShort ? "That is shorter than 10 characters." : null}
                value={a} onChange={(e) => setA(e.target.value)} />
              <TextField label="New password again" type="password" required autoComplete="new-password"
                error={mismatch ? "The two do not match." : null}
                value={b} onChange={(e) => setB(e.target.value)} />
              <Button type="submit" variant="primary" full disabled={!a || tooShort || mismatch}>Set the password</Button>
            </form>
          )}
        </Card>
      </div>
    </div>
  );
}
