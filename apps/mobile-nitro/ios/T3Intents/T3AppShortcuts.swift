import AppIntents

// Shared with the widget extension: the system resolves these intents there too, and looks for
// the phrases next to them.
struct T3AppShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: SendMessageIntent(),
      phrases: [
        "Message my agent in \(.applicationName)",
        "Send \(\.$thread) a message in \(.applicationName)",
      ],
      shortTitle: "Message Agent",
      systemImageName: "paperplane"
    )
    AppShortcut(
      intent: NewChatIntent(),
      phrases: [
        "Start a chat in \(.applicationName)",
        "Start a chat in \(\.$project) with \(.applicationName)",
      ],
      shortTitle: "Start Chat",
      systemImageName: "square.and.pencil"
    )
    AppShortcut(
      intent: CheckAgentsIntent(),
      phrases: [
        "Check my agents in \(.applicationName)",
        "What are my agents doing in \(.applicationName)",
      ],
      shortTitle: "Check Agents",
      systemImageName: "circle.dashed"
    )
    AppShortcut(
      intent: RunScheduledTaskIntent(),
      phrases: ["Run \(\.$task) in \(.applicationName)"],
      shortTitle: "Run Task",
      systemImageName: "clock"
    )
    AppShortcut(
      intent: AskBotIntent(),
      phrases: [
        "Ask \(\.$bot) in \(.applicationName)",
        "Message \(\.$bot) in \(.applicationName)",
      ],
      shortTitle: "Ask Bot",
      systemImageName: "person.crop.circle"
    )
    AppShortcut(
      intent: ApproveBotIntent(),
      phrases: ["Approve \(\.$bot) in \(.applicationName)"],
      shortTitle: "Approve Bot",
      systemImageName: "checkmark.shield"
    )
  }
}
