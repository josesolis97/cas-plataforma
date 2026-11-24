import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStopsSection, samePlan } from "../src/stopsnapshot";
import { MERGE_GAP_MS, type StopResult, type StopsFinished } from "../src/stopvisits";
import type { TripStop } from "../src/trips-store";

const MIN = 60_000;
const tripStop = (id: number, position: number, over: Partial<TripStop> = {}): TripStop => ({
  id, tripId: 1, position, geofenceId: 100 + id, name: `Stop ${id}`, area: `CIRCLE (-34.6 -58.4, ${id})`, shape: "circle", addedAt: "2026-10-28T09:00:00.000Z", addedBy: 9, ...over,
});
const result = (stopId: number, position: number, over: Partial<StopResult> = {}): StopResult => ({
  stopId, position, status: "not_visited", firstArrival: null, lastDeparture: null, visitCount: 0, totalDwellMs: 0, visits: [], outOfSequence: false, temp: null, ...over,
});

test("buildStopsSection lists stops in position order with frozen name, geofence, status, visits, temp and linked remitos", () => {
  const finished: StopsFinished = {
    minDwellMs: 5 * MIN,
    stops: [
      result(2, 1, { status: "not_visited" }),
      result(1, 0, {
        status: "visited",
        firstArrival: "2026-10-28T10:00:00.000Z",
        lastDeparture: "2026-10-28T11:30:00.000Z",
        visitCount: 2,
        totalDwellMs: 75 * MIN,
        visits: [
          { arrival: "2026-10-28T10:00:00.000Z", departure: "2026-10-28T10:30:00.000Z", dwellMs: 30 * MIN, arrivalClipped: true, departureClipped: false },
          { arrival: "2026-10-28T10:45:00.000Z", departure: "2026-10-28T11:30:00.000Z", dwellMs: 45 * MIN, arrivalClipped: false, departureClipped: true },
        ],
        outOfSequence: true,
        temp: { segments: 3, min: 3, max: 5, avg: 4.25, gapMinutes: 1.5 },
      }),
    ],
  };
  const section = buildStopsSection(finished, [tripStop(1, 0, { name: "Depot" }), tripStop(2, 1)], [{ remitoId: 20, stopId: 1 }, { remitoId: 10, stopId: 1 }, { remitoId: 30, stopId: 2 }]);
  assert.equal(section.minDwellMinutes, 5);
  assert.equal(section.mergeGapMinutes, MERGE_GAP_MS / MIN);
  assert.deepEqual(section.outOfSequence, [1]);
  assert.deepEqual(section.items.map((i) => i.stopId), [1, 2]);
  assert.deepEqual(section.items[0], {
    stopId: 1, position: 0, geofenceId: 101, name: "Depot", status: "visited",
    firstArrival: "2026-10-28T10:00:00.000Z", lastDeparture: "2026-10-28T11:30:00.000Z", visitCount: 2, totalDwellMinutes: 75,
    arrivalClipped: true, departureClipped: true, outOfSequence: true,
    visits: [
      { arrival: "2026-10-28T10:00:00.000Z", departure: "2026-10-28T10:30:00.000Z", dwellMinutes: 30, arrivalClipped: true, departureClipped: false },
      { arrival: "2026-10-28T10:45:00.000Z", departure: "2026-10-28T11:30:00.000Z", dwellMinutes: 45, arrivalClipped: false, departureClipped: true },
    ],
    temp: { segments: 3, min: 3, max: 5, avg: 4.25, gapMinutes: 1.5 },
    linkedRemitoIds: [10, 20],
  });
  assert.equal(section.items[1]!.status, "not_visited");
  assert.equal(section.items[1]!.arrivalClipped, false);
  assert.deepEqual(section.items[1]!.linkedRemitoIds, [30]);
});

test("buildStopsSection with no stops is an empty section that still records the thresholds", () => {
  const section = buildStopsSection({ minDwellMs: 2 * MIN, stops: [] }, [], []);
  assert.deepEqual(section, { minDwellMinutes: 2, mergeGapMinutes: 10, outOfSequence: [], items: [] });
});

test("samePlan compares stop id, position and area, and the remito links, ignoring order of links", () => {
  const stops = [tripStop(1, 0), tripStop(2, 1)];
  const links = [{ remitoId: 5, stopId: 1 }, { remitoId: 6, stopId: 2 }];
  assert.equal(samePlan({ stops, links }, { stops: stops.map((s) => ({ ...s, name: "renamed" })), links: [...links].reverse() }), true);
  assert.equal(samePlan({ stops, links }, { stops: [stops[0]!], links }), false, "removed");
  assert.equal(samePlan({ stops, links }, { stops: [...stops, tripStop(3, 2)], links }), false, "added");
  assert.equal(samePlan({ stops, links }, { stops: [tripStop(2, 0), tripStop(1, 1)], links }), false, "reordered");
  assert.equal(samePlan({ stops, links }, { stops: [stops[0]!, tripStop(2, 1, { area: "CIRCLE (0 0, 1)" })], links }), false, "area");
  assert.equal(samePlan({ stops, links }, { stops, links: [{ remitoId: 5, stopId: 2 }, links[1]!] }), false, "link moved");
  assert.equal(samePlan({ stops, links }, { stops, links: links.slice(1) }), false, "link cleared");
});
