/**
 * On/off switch: HeroUI v3's Switch (React Aria underneath) behind the app's
 * `checked` / `onCheckedChange` API.
 */
import { Switch as HeroSwitch } from "@heroui/react";

/** Props the app passes; `size` "default" is HeroUI's small, "sm" is smaller still. */
type Props = {
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  size?: "sm" | "default";
  className?: string;
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
};

/** The switch control alone; its label lives in the surrounding row. */
function Switch({
  checked,
  onCheckedChange,
  disabled,
  size = "default",
  className,
  id,
  ...labels
}: Props) {
  return (
    <HeroSwitch
      isSelected={checked}
      onChange={onCheckedChange}
      isDisabled={disabled}
      size="sm"
      className={size === "sm" ? `scale-90 ${className ?? ""}` : className}
      id={id}
      {...labels}
    >
      {/* Content is the pressable part that holds the hidden input; the field passes it the name. */}
      <HeroSwitch.Content>
        <HeroSwitch.Control>
          <HeroSwitch.Thumb />
        </HeroSwitch.Control>
      </HeroSwitch.Content>
    </HeroSwitch>
  );
}

export { Switch };
