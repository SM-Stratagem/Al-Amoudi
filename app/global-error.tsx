"use client";
/* The root layout itself failed, so none of it is here: this page brings its
   own <html>, <body> and stylesheet. Kept to the kit's card and error state,
   in the default palette (the company's colours are read in the layout that
   just failed). */
import "./globals.css";
import { ErrorView } from "./_ui/Boundary";

export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body>
        <title>Something went wrong</title>
        <main id="main">
          <ErrorView error={error} retry={retry} home="/" />
        </main>
      </body>
    </html>
  );
}
