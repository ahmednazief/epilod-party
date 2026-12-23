interface LogoMarkProps {
  size?: number;
  variant?: "app" | "party";
  className?: string;
}

export function LogoMark({
  size = 28,
  variant = "app",
  className = "",
}: LogoMarkProps) {
  return (
    <img
      src={variant === "party" ? "/watch-party-icon.png" : "/app-icon.png"}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={`block shrink-0 select-none object-contain ${className}`}
    />
  );
}
