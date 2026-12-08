import { useAtomValue } from "@effect/atom-react";
import { hasRelayRoute } from "@t3tools/client-runtime/connection";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type MobileServerUpdateEntry,
  runMobileServerUpdateAll,
} from "@t3tools/client-runtime/state/server";
import {
  AuthEnvironmentMaintainScope,
  type EnvironmentId,
  sessionGrantsScope,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { Fragment, useRef, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { msg } from "gt-i18n";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { cloudAccountAtom, relayEnvironmentDiscovery } from "../../state/cloud.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  describeOutdatedServer,
  environmentSession,
  serverEnvironment,
  updateOutdatedServer,
} from "../../state/server.ts";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { alert, confirmAlert } from "../../ui/uikit.ts";
import { useTheme } from "../../ui/theme.ts";
import { CloudEnvironmentRows, ConnectionEnvironmentRow } from "./EnvironmentRows.tsx";
import { checkEnvironmentUpdate } from "./environmentUpdate.ts";

/** apps/mobile's Environments page: this device's environments, then OpenConnect's. */
export function EnvironmentsScreen() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const presentations = [...useAtomValue(environmentPresentations.presentationsAtom).values()];
  const signedIn = useAtomValue(cloudAccountAtom) !== null;
  const [refreshing, setRefreshing] = useState(false);
  const updatingAllRef = useRef(false);
  const hasConnectedEnvironment = presentations.some(
    (presentation) =>
      presentation.entry.enabled &&
      (presentation.connection.phase === "connected" ||
        presentation.entry.serverUpdateRequired === true),
  );
  const pinned = presentations.filter((presentation) => presentation.entry.pinned === true);
  const local = presentations.filter(
    (presentation) => presentation.entry.pinned !== true && !hasRelayRoute(presentation.entry),
  );
  const cloud = presentations.filter(
    (presentation) => presentation.entry.pinned !== true && hasRelayRoute(presentation.entry),
  );
  const open = (environmentId: EnvironmentId) => navigation.push("Environment", { environmentId });

  const renderCard = (key: string, items: typeof presentations) => (
    <View
      key={key}
      layout={{ overflow: "hidden" }}
      style={{ background: theme.groupedCard, cornerRadius: 24 }}
    >
      {items.map((presentation, index) => (
        <Fragment key={presentation.entry.target.environmentId}>
          {index === 0 ? null : (
            <View layout={{ height: 1, marginLeft: 16 }} style={{ background: theme.separator }} />
          )}
          <ConnectionEnvironmentRow
            presentation={presentation}
            expanded={false}
            opensDetails
            onToggle={() => open(presentation.entry.target.environmentId)}
          />
        </Fragment>
      ))}
    </View>
  );

  const refresh = () => {
    if (!signedIn || refreshing) return;
    setRefreshing(true);
    void runAtomCommand(appAtomRegistry, relayEnvironmentDiscovery.refresh, undefined).finally(() =>
      setRefreshing(false),
    );
  };

  const handleUpdateAll = async () => {
    if (updatingAllRef.current) return;
    updatingAllRef.current = true;
    try {
      const entries: MobileServerUpdateEntry[] = presentations.map((presentation) => {
        const { entry, connection } = presentation;
        const environmentId = entry.target.environmentId;
        const connected = connection.phase === "connected";
        const sessionResult = appAtomRegistry.get(
          environmentSession.sessionStateAtom(environmentId),
        );
        const session = AsyncResult.getOrElse(sessionResult, () => null);
        return {
          environmentId,
          label: entry.target.label,
          enabled: entry.enabled,
          connected,
          outdated: entry.serverUpdateRequired === true,
          canMaintain:
            !AsyncResult.isFailure(sessionResult) &&
            session?.authenticated === true &&
            sessionGrantsScope(session, AuthEnvironmentMaintainScope),
          serverConfig: appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId)),
          updateStatus: appAtomRegistry.get(serverEnvironment.updateStateAtom(environmentId))
            .status,
        };
      });
      await runMobileServerUpdateAll({
        entries,
        resolve: mNow,
        describeOutdated: async (environmentId) => {
          const described = await runAtomCommand(
            appAtomRegistry,
            describeOutdatedServer,
            environmentId,
          );
          return AsyncResult.isSuccess(described) ? described.value.serverVersion : null;
        },
        findUpdateForVersion: async (sampleVersion) => {
          const result = await runAtomCommand(
            appAtomRegistry,
            checkEnvironmentUpdate,
            sampleVersion,
          );
          if (AsyncResult.isFailure(result)) throw squashAtomCommandFailure(result);
          return result.value;
        },
        confirm: (title, message, confirmTitle) => confirmAlert({ title, message, confirmTitle }),
        alert,
        runUpdate: async (target) => {
          const result = target.outdated
            ? await runAtomCommand(appAtomRegistry, updateOutdatedServer, {
                environmentId: target.environmentId,
                input: { targetVersion: target.targetVersion },
                fromVersion: target.serverVersion,
              })
            : await runAtomCommand(appAtomRegistry, serverEnvironment.updateServer, {
                environmentId: target.environmentId,
                input: { targetVersion: target.targetVersion },
              });
          if (!AsyncResult.isFailure(result)) return null;
          const cause = squashAtomCommandFailure(result);
          return cause instanceof Error
            ? (errorDisplayMessage(cause, mNow) ?? cause.message)
            : mNow(msg("Update failed."));
        },
      });
    } finally {
      updatingAllRef.current = false;
    }
  };

  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        itemStyle="standard"
        actions={{
          items: [
            ...(signedIn
              ? [
                  {
                    id: "refresh",
                    title: m(msg("Refresh cloud environments")),
                    systemImage: "arrow.clockwise",
                  },
                ]
              : []),
            ...(hasConnectedEnvironment
              ? [
                  {
                    id: "update-all",
                    title: m(msg("Update all")),
                    systemImage: "arrow.up.circle",
                  },
                ]
              : []),
            { id: "add", title: m(msg("Add environment")), systemImage: "plus" },
          ],
          onSelect: (id) => {
            if (id === "add") navigation.push("AddEnvironment", undefined);
            else if (id === "update-all") void handleUpdateAll();
            else refresh();
          },
        }}
      />
      <ScrollPage
        paddingTop={16}
        paddingBottom={24}
        paddingHorizontal={20}
        background={theme.screen}
        {...(signedIn ? { refreshControl: { refreshing, onRefresh: refresh } } : {})}
      >
        {pinned.length > 0 ? (
          <View key="pinned" layout={{ gap: 12, paddingBottom: local.length > 0 ? 20 : 0 }}>
            <Text
              fontSize={14}
              fontWeight="bold"
              color={theme.secondary}
              layout={{ paddingLeft: 4 }}
            >
              {m(
                msg({ context: "section heading for pinned environments" })`Pinned`,
              ).toLocaleUpperCase()}
            </Text>
            {renderCard("pinned-card", pinned)}
          </View>
        ) : null}
        {local.length === 0 && pinned.length === 0 && cloud.length === 0 ? (
          <View
            key="empty"
            layout={{
              alignItems: "center",
              gap: 12,
              paddingLeft: 24,
              paddingRight: 24,
              paddingTop: 32,
              paddingBottom: 32,
            }}
            style={{ background: theme.groupedCard, cornerRadius: 24 }}
          >
            <View
              layout={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}
              style={{ background: theme.subtle, cornerRadius: 16 }}
            >
              <Icon
                name="point.3.connected.trianglepath.dotted"
                size={20}
                color={theme.iconMuted}
              />
            </View>
            <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
              {m(msg("No environments connected yet."))}
            </Text>
            <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
              {m(msg("Tap + to add one."))}
            </Text>
          </View>
        ) : local.length > 0 ? (
          pinned.length > 0 ? (
            <View key="local" layout={{ gap: 12 }}>
              <Text
                fontSize={14}
                fontWeight="bold"
                color={theme.secondary}
                layout={{ paddingLeft: 4 }}
              >
                {m(
                  msg({ context: "section heading for unpinned environments" })`Other environments`,
                ).toLocaleUpperCase()}
              </Text>
              {renderCard("local-card", local)}
            </View>
          ) : (
            renderCard("local", local)
          )
        ) : null}
        <CloudEnvironmentRows key="cloud" connected={cloud} onOpenEnvironment={open} />
      </ScrollPage>
    </View>
  );
}
