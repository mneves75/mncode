/**
 * OpenKodo's client definition: settings form, label, and glyph.
 * Browser- and React Native-safe.
 *
 * @module provider-openkodo/client
 */
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { OpenKodoSettings } from "./settings.ts";

export const OPENKODO_DRIVER_KIND = ProviderDriverKind.make("openkodo");

export const openKodoClient = defineProviderClient({
  driverKind: OPENKODO_DRIVER_KIND,
  label: "OpenKodo",
  settingsSchema: OpenKodoSettings,
  icon: {
    viewBox: "0 0 64 64",
    fill: { light: "#FF6A3D", dark: "#FF6A3D" },
    paths: [
      {
        d: "M16 0H48A16 16 0 0 1 64 16V48A16 16 0 0 1 48 64H16A16 16 0 0 1 0 48V16A16 16 0 0 1 16 0Z",
        fill: { light: "#111417", dark: "#22272E" },
      },
      {
        d: "M16.5 16A2.5 2.5 0 0 1 21.5 16V48A2.5 2.5 0 0 1 16.5 48ZM17.23 31.23L34.23 14.23A2.5 2.5 0 0 1 37.77 17.77L20.77 34.77A2.5 2.5 0 0 1 17.23 31.23ZM20.55 31.04L39.55 46.04A2.5 2.5 0 0 1 36.45 49.96L17.45 34.96A2.5 2.5 0 0 1 20.55 31.04Z",
        fillRule: "nonzero",
        fill: { light: "#F4F1EA", dark: "#F4F1EA" },
      },
      {
        d: "M47 12A5 5 0 1 1 47 22A5 5 0 1 1 47 12Z",
        fill: { light: "#FF6A3D", dark: "#FF6A3D" },
      },
    ],
  },
});
