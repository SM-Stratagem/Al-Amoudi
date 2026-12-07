/** §12 — one account per role, scope-limited examples, one owner.
 *  One shared demo password, printed only by the launcher, never committed. */
import { Rng } from "./rng.ts";
import { ROLE_PERMISSIONS, ROLES } from "../lib/sx/constants.ts";

export interface SeedUser {
  email: string; name: string; role: string;
  scope: Array<{ kind: "region" | "location" | "customer"; value: string }>;
  twoFactor: boolean;
}

export function buildPeople(rng: Rng, regions: string[], branchCodes: string[], depotCodes: string[]): SeedUser[] {
  const users: SeedUser[] = [
    { email: "owner@demo.partscontrol.app", name: "Demo Owner", role: "owner", scope: [], twoFactor: true },
    { email: "ops@demo.partscontrol.app", name: "Demo Supply Chain", role: "ops", scope: [], twoFactor: false },
    { email: "depot@demo.partscontrol.app", name: "Demo Depot Manager", role: "depot", scope: [], twoFactor: false },
    { email: "branch@demo.partscontrol.app", name: "Demo Branch Manager", role: "branch", scope: [], twoFactor: false },
    { email: "sales@demo.partscontrol.app", name: "Demo Sales Manager", role: "sales", scope: [], twoFactor: false },
    { email: "finance@demo.partscontrol.app", name: "Demo Finance", role: "finance", scope: [], twoFactor: false },
    { email: "counter@demo.partscontrol.app", name: "Demo Counter Staff", role: "counter", scope: [], twoFactor: false },
    { email: "viewer@demo.partscontrol.app", name: "Demo Viewer", role: "viewer", scope: [], twoFactor: false },
  ];

  /* scope-limited examples — a branch manager on two branches, a regional
     sales manager on one region, a depot manager on one depot */
  if (branchCodes.length >= 2) {
    users.push({
      email: "branch.west@demo.partscontrol.app",
      name: "Demo Branch Manager (2 branches)",
      role: "branch",
      scope: [
        { kind: "location", value: branchCodes[0] },
        { kind: "location", value: branchCodes[1] },
      ],
      twoFactor: false,
    });
  }
  if (regions.length > 1) {
    users.push({
      email: "sales.east@demo.partscontrol.app",
      name: `Demo Sales Manager (${regions[2] ?? regions[1]})`,
      role: "sales",
      scope: [{ kind: "region", value: regions[2] ?? regions[1] }],
      twoFactor: false,
    });
  }
  if (depotCodes.length > 0) {
    users.push({
      email: "depot.one@demo.partscontrol.app",
      name: "Demo Depot Manager (one depot)",
      role: "depot",
      scope: [{ kind: "location", value: depotCodes[0] }],
      twoFactor: false,
    });
  }
  users.push(
    { email: "counter2@demo.partscontrol.app", name: "Demo Counter Staff 2", role: "counter", scope: branchCodes[0] ? [{ kind: "location", value: branchCodes[0] }] : [], twoFactor: false },
    { email: "ops2@demo.partscontrol.app", name: "Demo Buyer", role: "ops", scope: [], twoFactor: false },
  );

  void rng;
  return users;
}

export function roleRows() {
  return ROLES.map((r) => ({
    key: r.key,
    label: r.label,
    builtIn: 1,
    permissions: (ROLE_PERMISSIONS[r.key] ?? []).join(","),
  }));
}
