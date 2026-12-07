"use client";
import * as React from "react";
import Link from "next/link";
import { Button, Card, TextField } from "@/components/sx";

export default function ForgotPasswordPage() {
  const [email, setEmail] = React.useState("");
  const [sent, setSent] = React.useState(false);
  return (
    <div className="sx-hero flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <h1 className="mb-4 text-center text-[24px] font-bold tracking-[-0.6px]">Forgot your password?</h1>
        <Card>
          {sent ? (
            <>
              <p className="text-[13px]">
                If <span className="font-semibold">{email}</span> belongs to an account, we have sent a link to set a new password.
              </p>
              <p className="mt-2 text-[12px] text-muted">
                The link lasts an hour. Check the junk folder if it does not arrive.
              </p>
            </>
          ) : (
            <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); setSent(true); }}>
              <TextField label="Email address" type="email" required autoComplete="username"
                hint="We will send a link to set a new password."
                value={email} onChange={(e) => setEmail(e.target.value)} />
              <Button type="submit" variant="primary" full>Send the link</Button>
            </form>
          )}
          <Link href="/login" className="sx-focus mt-3 block rounded text-center text-[12px] text-brand-deep underline">
            Back to sign in
          </Link>
        </Card>
      </div>
    </div>
  );
}
