import { Box, Text } from "ink";

export function HelpView() {
  const rows: Array<[string, string]> = [
    ["1–4 / Tab", "Switch views (Approvals, Devices, Activity, Settings)"],
    ["?", "Toggle this help · Esc closes it"],
    ["q / Ctrl+C", "Quit ai-agent-ssh-proxy"],
    ["Approvals: ↑/↓ j/k", "Select a pending request"],
    ["Approvals: c", "View the full sudo command in a scrollable review modal"],
    ["Approvals: a", "Allow token / approve sudo once"],
    ["Approvals: t", "Trust the exact sudo command until restart"],
    ["Approvals: d", "Deny the request"],
    [
      "Command review: ↑/↓ j/k PgUp/PgDn",
      "Scroll · g top · G bottom · Esc / c / Enter close",
    ],
    ["Devices: ↑/↓ j/k", "Select a device"],
    [
      "Devices: Enter / c",
      "Connect - key passphrase or SSH + sudo passwords in masked dialogs",
    ],
    ["Devices: x", "Disconnect and revoke the device's tokens"],
    ["Activity: j/k PgUp/PgDn", "Scroll · g oldest · G latest"],
    [
      "Settings: ↑/↓ Enter/Space",
      "Toggle notifications/sound, edit sound path",
    ],
    ["Settings: p / r", "Play test sound / reset to bundled sound file"],
  ];

  return (
    <Box
      flexGrow={1}
      flexDirection="column"
      borderStyle="round"
      borderColor="cyan"
      paddingX={1}
      overflow="hidden"
    >
      <Text bold color="cyan">
        Help - ai-agent-ssh-proxy
      </Text>
      <Text dimColor>
        Approval prompts show the agent's concise summary and intent. Press c
        on a sudo approval to review the full command in a modal before
        deciding.
      </Text>
      <Box marginTop={1} flexDirection="column">
        {rows.map(([keys, description]) => (
          <Box key={keys}>
            <Box width={28}>
              <Text color="yellow">{keys}</Text>
            </Box>
            <Text>{description}</Text>
          </Box>
        ))}
      </Box>
      <Box flexGrow={1} />
      <Text dimColor>Press any key to close help.</Text>
    </Box>
  );
}
