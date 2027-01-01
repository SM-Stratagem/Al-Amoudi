/**
 * The dispatch table — §16.2: the ONLY thing that knows modules exist.
 * Swapping it for an HTTP proxy to a real engine is this one file.
 */
import type { Ctx, ModuleDef } from "../types.ts";

import companies from "./companies.ts";
import hr from "./hr.ts";
import boardroom from "./boardroom.ts";
import owner from "./owner.ts";
import skus from "./skus.ts";
import salesmen from "./salesmen.ts";
import rbac from "./rbac.ts";
import stock from "./stock.ts";
import analytics from "./analytics.ts";
import parts from "./parts.ts";
import fillrate from "./fillrate.ts";
import fitment from "./fitment.ts";
import lostsales from "./lostsales.ts";
import ageing from "./ageing.ts";
import msl from "./msl.ts";
import transfer from "./transfer.ts";
import shipments from "./shipments.ts";
import tracker from "./tracker.ts";
import pipeline from "./pipeline.ts";
import supply from "./supply.ts";
import reorder from "./reorder.ts";
import crm from "./crm.ts";
import credit from "./credit.ts";
import scheme from "./scheme.ts";
import expected from "./expected.ts";
import pricing from "./pricing.ts";
import budgets from "./budgets.ts";
import returns from "./returns.ts";
import opportunity from "./opportunity.ts";
import trends from "./trends.ts";
import map from "./map.ts";
import priority from "./priority.ts";
import tasks from "./tasks.ts";
import kpi from "./kpi.ts";
import quality from "./quality.ts";
import datacentre from "./datacentre.ts";
import locations from "./locations.ts";
import config from "./config.ts";
import admin from "./admin.ts";
import audit from "./audit.ts";
import account from "./account.ts";
import connectors from "./connectors.ts";
import assistant from "./assistant.ts";
import exporter from "./exporter.ts";
import glossary from "./glossary.ts";
import notifications from "./notifications.ts";
import supersession from "./supersession.ts";
import platform from "./platform.ts";
import uploads from "./uploads.ts";
import people from "./people.ts";
import lifecycle from "./lifecycle.ts";
import ingest from "./ingest.ts";
import maintenance from "./maintenance.ts";
import messaging from "./messaging.ts";
import search from "./search.ts";
import mail from "./mail.ts";
import training from "./training.ts";
import hrfile from "./hrfile.ts";
import figures from "./figures.ts";

export const MODULES: Record<string, (ctx: Ctx) => ModuleDef> = {
  companies,
  boardroom,
  owner,
  skus,
  salesmen,
  hr,
  rbac, stock, analytics, parts, fillrate, fitment, lostsales, ageing, msl, transfer,
  shipments, tracker, pipeline, supply, reorder, crm, credit, scheme, expected, pricing, budgets,
  returns, opportunity, trends, map, priority, tasks, kpi, quality, datacentre,
  locations, config, admin, audit, account, connectors, assistant, exporter,
  glossary, notifications, supersession, platform, uploads, people,
  lifecycle,
  ingest,
  maintenance,
  messaging,
  search,
  mail,
  training,
  hrfile,
  figures,
};
