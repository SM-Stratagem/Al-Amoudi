/**
 * "Good morning, Vikram." A sign-in's name is sometimes a person's and
 * sometimes a job ("Group Owner", "HR Administrator"), and greeting
 * somebody as "Group" or "HR" reads like a mistake. So the first word is
 * used only when it looks like a given name; otherwise it is just
 * "Good morning".
 */

/* Words that start the name of a post rather than a person. */
const NOT_A_GIVEN_NAME = new Set([
  "group", "owner", "super", "platform", "developer", "hr", "operations", "ops",
  "accounts", "accountant", "administrator", "admin", "staff", "team", "manager",
  "the", "store", "shop", "branch", "finance", "sales", "counter", "demo", "test",
]);

export function firstName(name: string | null | undefined): string | null {
  const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  if (!first || !/^\p{L}/u.test(first)) return null;
  if (NOT_A_GIVEN_NAME.has(first.toLowerCase())) return null;
  return first;
}

export function partOfDay(hour: number): string {
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

export function greeting(name: string | null | undefined, hour: number): string {
  const who = firstName(name);
  return who ? `${partOfDay(hour)}, ${who}` : partOfDay(hour);
}
