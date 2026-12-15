/** §6 "What the words mean" — every `?` in the app links here. */
import type { Ctx, ModuleDef } from "../types.ts";

export interface Term { key: string; term: string; group: string; meaning: string; example: string; whereSeen: string }

export const TERMS: Term[] = [
  /* -------------------------------------------------- availability */
  { key: "fill-rate", term: "Fill rate", group: "Availability",
    meaning: "Of the places that carry a part, the share that have it on the shelf today.",
    example: "Twelve branches carry the oil filter; nine have it. The fill rate is 75%.",
    whereSeen: "Today, Fill rate, Supply pipeline" },
  { key: "first-pick", term: "First pick", group: "Availability",
    meaning: "How often a customer gets what they asked for straight off the shelf, first time. It only means anything where staff log the requests they could not fill.",
    example: "A hundred requests at the counter, eighty-five filled from stock: 85%.",
    whereSeen: "Fill rate, Lost sales" },
  { key: "carries", term: "Carries", group: "Availability",
    meaning: "A location carries a part if it held or sold it in the last six months. Only those locations count toward fill rate.",
    example: "A branch that has never stocked a part does not drag its fill rate down.",
    whereSeen: "Fill rate" },
  { key: "msl", term: "Minimum shelf stock (MSL)", group: "Availability",
    meaning: "The least we want on a shelf, so the counter does not run dry between deliveries.",
    example: "Keep three brake pad sets at every branch.",
    whereSeen: "Minimum shelf stock, Where is my stock" },
  { key: "weeks-of-stock", term: "Weeks of stock left", group: "Availability",
    meaning: "How many weeks the stock on hand would last at the recent rate of selling.",
    example: "Forty on the shelf, ten a week: four weeks left.",
    whereSeen: "Where is my stock, Cover and ageing" },

  /* -------------------------------------------------- the catalogue */
  { key: "supersession", term: "Supersession", group: "The catalogue",
    meaning: "When a maker replaces one part number with another. The old one still sells until it runs out, and demand follows the chain.",
    example: "FL-01042 was replaced by FL-01043. Demand for the old one counts toward the new one.",
    whereSeen: "Parts, Where is my stock, Fill rate" },
  { key: "nla", term: "No longer available (NLA)", group: "The catalogue",
    meaning: "Nobody supplies the part any more. What we hold is all there will ever be.",
    example: "An old model's door mirror. Price often rises as stock runs down.",
    whereSeen: "Parts, Cover and ageing" },
  { key: "movement-class", term: "Movement class", group: "The catalogue",
    meaning: "How often a part is asked for, counted in separate requests rather than units. A to D, then N for nothing at all.",
    example: "One fleet order of 500 filters is one request, not five hundred.",
    whereSeen: "Parts, Reorder sheet" },
  { key: "hits", term: "Hits (demand lines)", group: "The catalogue",
    meaning: "The number of separate times a part was asked for, whatever the quantity each time.",
    example: "Twelve requests in a year makes a class A part.",
    whereSeen: "Parts, Trends" },
  { key: "oem-oes", term: "OEM, OES and aftermarket", group: "The catalogue",
    meaning: "OEM is the vehicle maker's own box. OES is the same factory under its own name. Aftermarket is anybody else.",
    example: "The same filter sold three ways at three prices.",
    whereSeen: "Parts, Prices" },
  { key: "fitment", term: "Fitment", group: "The catalogue",
    meaning: "Which vehicles a part fits. Without it, nobody can find the part by vehicle.",
    example: "This brake disc fits a Hilux from 2015 to 2020 with the 2.8 diesel.",
    whereSeen: "Vehicle fitment, Parts" },
  { key: "parc", term: "Parc", group: "The catalogue",
    meaning: "How many of a vehicle are actually on the road locally. It is what makes a part worth stocking.",
    example: "Twenty thousand Hiluxes locally means its filters will sell.",
    whereSeen: "Vehicle fitment, Lost sales" },
  { key: "vin", term: "VIN", group: "The catalogue",
    meaning: "The seventeen-character number on a vehicle. It plainly carries the maker, the country of build and the model year. Everything else needs a decoder service, and we do not guess it.",
    example: "Character ten gives the year.",
    whereSeen: "Vehicle fitment" },

  /* -------------------------------------------------- selling */
  { key: "counter-sales", term: "Counter sales", group: "Selling",
    meaning: "What actually left the shelf at a branch, to a walk-in or a workshop.",
    example: "Different from what we invoiced a trade account, which may still be sitting on their shelf.",
    whereSeen: "Today, Sales summary" },
  { key: "trade-sales", term: "Sales to trade accounts", group: "Selling",
    meaning: "What we invoiced to workshops, garages, fleets and dealers.",
    example: "A fleet's monthly order, invoiced on terms.",
    whereSeen: "Today, Customers" },
  { key: "stock-turn", term: "Stock turn", group: "Selling",
    meaning: "How many times a year the stock we hold is sold and replaced.",
    example: "Four turns a year means about three months of stock on hand.",
    whereSeen: "Customers, Sales summary" },
  { key: "lost-sale-recorded", term: "Lost sale (recorded)", group: "Selling",
    meaning: "A request the counter could not fill, logged by the person who turned it away. The single most valuable thing anyone records here.",
    example: "A customer wanted a water pump; we had none; it was logged with the reason.",
    whereSeen: "Lost sales" },
  { key: "lost-sale-estimated", term: "Lost sale (estimated)", group: "Selling",
    meaning: "What we think a branch would have sold had the shelf not been empty, worked out by comparing it with other branches in the region.",
    example: "Never added to the recorded figure without saying so.",
    whereSeen: "Lost sales" },
  { key: "range-gap", term: "Range gap", group: "Selling",
    meaning: "Something customers keep asking for that we do not stock at all.",
    example: "Six requests this quarter for a part we have never ranged.",
    whereSeen: "Lost sales, Opportunities" },

  /* -------------------------------------------------- ordering */
  { key: "lead-time", term: "Lead time", group: "Ordering",
    meaning: "How long from placing an order to it being on our shelf: production plus shipping.",
    example: "Forty-five days to make, twenty days at sea: sixty-five days.",
    whereSeen: "Reorder sheet, Suppliers, Supply pipeline" },
  { key: "cover", term: "Days of cover", group: "Ordering",
    meaning: "How many days the stock on hand will last at the recent rate of selling.",
    example: "Thirty-four days of cover against a sixty-five-day lead time means ordering now is already late.",
    whereSeen: "Reorder sheet, Cover and ageing" },
  { key: "buffer", term: "Buffer (safety stock)", group: "Ordering",
    meaning: "Extra stock held on top of expected demand, so a normal swing or a late delivery does not empty the shelf.",
    example: "Held higher for fast-moving parts than for rare ones.",
    whereSeen: "Supply pipeline, Replenishment" },
  { key: "service-level", term: "Service level", group: "Ordering",
    meaning: "How often we intend to have a part when it is asked for. Set higher for the parts people need most.",
    example: "98% for class A, 85% for class D.",
    whereSeen: "Settings, Replenishment" },
  { key: "vor", term: "VOR (vehicle off road)", group: "Ordering",
    meaning: "An emergency order, flown instead of shipped, because a vehicle cannot be driven until the part arrives.",
    example: "Costs more per kilo, but the alternative is a workshop bay standing idle.",
    whereSeen: "Supply pipeline, Replenishment" },
  { key: "mpq", term: "Pack size", group: "Ordering",
    meaning: "The smallest number a supplier will sell. Orders are rounded up to a whole pack.",
    example: "Packs of twelve, so an order for nine becomes twelve.",
    whereSeen: "Reorder sheet" },
  { key: "croston", term: "Croston method", group: "Ordering",
    meaning: "A way of forecasting stop-start demand: how big a request usually is, and how long between requests. Right for most of a parts catalogue.",
    example: "A part asked for twice a year, three at a time.",
    whereSeen: "Reorder sheet, Why this quantity" },

  /* -------------------------------------------------- stock health */
  { key: "eo", term: "Excess and obsolete (E&O)", group: "Stock health",
    meaning: "Stock we hold more of than we will sell, or that nobody wants any more.",
    example: "Four years' worth of a part for a model nobody drives now.",
    whereSeen: "Cover and ageing, Opportunities" },
  { key: "provision", term: "E&O provision", group: "Stock health",
    meaning: "What finance writes down against stock that is unlikely to sell, as a share of its cost.",
    example: "A quarter at six months old, half at a year, all of it at two years.",
    whereSeen: "Cover and ageing" },
  { key: "ageing", term: "Ageing", group: "Stock health",
    meaning: "How long the stock on the shelf has been there. Worked out exactly from receipts where we can, estimated where we cannot.",
    example: "Ninety units older than a year.",
    whereSeen: "Cover and ageing" },
  { key: "negative-stock", term: "Negative stock", group: "Stock health",
    meaning: "A balance below zero. It is always a counting error, and it counts as empty everywhere in this product.",
    example: "Minus three on the shelf means the shelf is empty and the books are wrong.",
    whereSeen: "Where is my stock, Data quality" },

  /* -------------------------------------------------- returns */
  { key: "core", term: "Core and core charge", group: "Returns",
    meaning: "A surcharge on a rebuilt part, refunded when the old unit comes back so it can be rebuilt again.",
    example: "A reman starter costs more until the old starter is returned.",
    whereSeen: "Returns, Parts, Prices" },
  { key: "core-outstanding", term: "Cores outstanding", group: "Returns",
    meaning: "Old units customers still owe us, and the money tied up in them.",
    example: "Forty cores owed, worth real money sitting in workshops.",
    whereSeen: "Returns, Priority lists" },
  { key: "restocking-fee", term: "Restocking fee", group: "Returns",
    meaning: "What we keep when a customer returns a perfectly good part they ordered by mistake.",
    example: "Fifteen per cent of the sale price.",
    whereSeen: "Returns" },

  /* -------------------------------------------------- trust */
  { key: "as-of", term: "As of", group: "Trusting the numbers",
    meaning: "The date a figure was last brought up to date, and where it came from.",
    example: "“as of 30 Sep · ERP”.",
    whereSeen: "Every page" },
  { key: "needs-data", term: "Needs data", group: "Trusting the numbers",
    meaning: "We cannot work the figure out, and will not show a zero or a guess instead. The reason is always given.",
    example: "“Cannot be measured — only one comparable branch.”",
    whereSeen: "Every page" },
  { key: "source-of-truth", term: "Source of truth", group: "Trusting the numbers",
    meaning: "Which system a figure comes from when more than one has an answer.",
    example: "Stock from the ERP, sales from a file import.",
    whereSeen: "Locations, Data quality" },
  { key: "data-quality-score", term: "Data quality score", group: "Trusting the numbers",
    meaning: "A mark out of a hundred for how trustworthy the figures are, across eight areas.",
    example: "Ninety or above is good; below seventy needs work.",
    whereSeen: "Data quality" },
  { key: "unmatched", term: "Unmatched item", group: "Trusting the numbers",
    meaning: "A code from a source system we could not match to one of our parts, so its units are not counted anywhere.",
    example: "A supplier's own code that is not in our catalogue.",
    whereSeen: "Data Centre, Priority lists" },
];

export default (ctx: Ctx): ModuleDef => {
  const { u } = ctx;
  return {
    routes: {
      "GET glossary": async (req, _res, q) => {
        /* Every `?` links here, and staff and HR see those too. The words
           are no secret; they need only be signed in to some part of it. */
        u.needAny(req, ["dashboard.view", "hr.view", "self.service"]);
        const search = u.str(q.q);
        let rows = TERMS;
        if (search) {
          const needle = search.toLowerCase();
          rows = TERMS.filter((t) =>
            t.term.toLowerCase().includes(needle) || t.meaning.toLowerCase().includes(needle));
        }
        const groups = [...new Set(TERMS.map((t) => t.group))];
        return { rows, total: rows.length, groups };
      },
    },
    api: { TERMS },
  };
};
