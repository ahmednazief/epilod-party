export const FUNNY_ROOM_NAMES: readonly string[] = [
  "Zinger Sandwich",
  "Banana",
  "Crispy Falafel",
  "Spicy Shawarma",
  "Chaotic Pickle",
  "Turbo Potato",
  "Ninja Avocado",
  "Disco Waffle",
  "Sneaky Nugget",
  "Cosmic Taco",
  "Dramatic Onion",
  "Sleepy Burrito",
  "Flying Samosa",
  "Cheesy Nacho",
  "Wobbly Pudding",
  "Crunchy Toast",
  "Suspicious Cat",
  "Chaotic Goose",
  "Midnight Popcorn",
  "Fluffy Pancake",
  "Bouncy Mango",
  "Velvet Pretzel",
  "Laser Croissant",
  "Grumpy Muffin",
  "Sassy Dumpling",
  "Mighty Broccoli",
  "Golden Kunafa",
  "Toasted Bagel",
  "Pixel Penguin",
  "Dizzy Donut",
  "Chill Pineapple",
  "Happy Biscuit",
  "Greedy Gremlin",
  "Silly Duckling",
  "Juicy Burger",
  "Choco Brownie",
  "Rocket Koshari",
  "Lucky Cookie",
  "Funky Meatball",
  "Zesty Lemon",
  "Wacky Noodle",
  "Fizzy Soda",
  "Sparkly Churro",
  "Sneaky Panda",
  "Lazy Koala",
] as const;

function randomIndex(max: number): number {
  if (max <= 1) return 0;
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const limit = Math.floor(256 / max) * max;
    const buf = new Uint8Array(8);
    while (true) {
      crypto.getRandomValues(buf);
      for (const byte of buf) {
        if (byte < limit) return byte % max;
      }
    }
  }
  return Math.floor(Math.random() * max);
}

/**
 * Picks a funny random display name for a newly created Watch Party room,
 * avoiding recently used names when available.
 */
export function generateRandomRoomName(excludeNames: readonly string[] = []): string {
  const excluded = new Set(
    excludeNames
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name.length > 0),
  );
  const pool = FUNNY_ROOM_NAMES.filter((name) => !excluded.has(name.toLowerCase()));
  const candidates = pool.length > 0 ? pool : FUNNY_ROOM_NAMES;
  return candidates[randomIndex(candidates.length)];
}
