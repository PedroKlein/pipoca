import { Avatar, Icon, Menu } from "@pipoca/ui";
import type { ReactElement } from "react";
import { request } from "../data/client";
import { useDisplayName } from "../data/hooks";
import { href, navigate } from "../router";
import { type ThemeChoice, useTheme } from "../theme";

const themes: readonly {
  readonly choice: ThemeChoice;
  readonly label: string;
}[] = [
  { choice: "system", label: "System theme" },
  { choice: "light", label: "Light theme" },
  { choice: "dark", label: "Dark theme" },
];

// Settings, the theme and signing out, behind the user's name like Claude Code's account
// menu (ADR 0040).
export function AccountMenu(): ReactElement {
  const user = useDisplayName();
  const [theme, setTheme] = useTheme();

  return (
    <Menu
      label="Account"
      side="above"
      align="stretch"
      className="border-t border-line p-2"
      triggerClassName="w-full justify-start text-label text-fg"
      trigger={
        <>
          <Avatar
            name={user}
            size="xs"
            className="bg-accent-tint text-accent"
          />
          <span className="flex-1 truncate text-left">{user}</span>
          <Icon name="settings" className="text-fg-dim" />
        </>
      }
      items={[
        {
          label: "Settings",
          icon: "settings",
          run: () => {
            navigate(href("settings"));
          },
        },
        ...themes.map(({ choice, label }, index) => ({
          label,
          checked: theme === choice,
          divided: index === 0,
          run: () => {
            setTheme(choice);
          },
        })),
        {
          label: "Sign out",
          divided: true,
          run: () => {
            void request("auth.session.remove").finally(() => {
              location.replace("/");
            });
          },
        },
      ]}
    />
  );
}

// Plugin pages show in the sidebar when pinned, and the rest under More, like
// Claude Code's sidebar (ADR 0040). Someone who never changed their pins has
// the ones the plugins pin.
