/**
 * Avatar primitive on HeroUI v3's Avatar: a round photo with a fallback (initials) while
 * the photo loads or when there is none.
 */
import { Avatar as HeroAvatar } from "@heroui/react";
import type { ComponentProps } from "react";
import { cn } from "../../lib/cn";

/** The round frame. */
function Avatar({ className, ...props }: ComponentProps<typeof HeroAvatar>) {
  return <HeroAvatar className={cn("size-8", className)} {...props} />;
}

/** The photo. */
function AvatarImage(props: ComponentProps<typeof HeroAvatar.Image>) {
  return <HeroAvatar.Image {...props} />;
}

/** Shown while the photo loads or when there is none. */
function AvatarFallback(props: ComponentProps<typeof HeroAvatar.Fallback>) {
  return <HeroAvatar.Fallback {...props} />;
}

export { Avatar, AvatarFallback, AvatarImage };
