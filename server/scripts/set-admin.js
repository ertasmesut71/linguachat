#!/usr/bin/env node
/**
 * Makes ONE existing user a platform admin (users.role = "admin").
 * Meant for the Render Shell (DATABASE_URL is already in the environment):
 *
 *   node server/scripts/set-admin.js <phone or e-mail>
 *
 * - Finds the user by e-mail (contains "@") or phone number (normalized like sign-in).
 * - Prints the current role first; changes only that user's role column.
 * - Already admin → nothing is written. Deleted accounts are refused.
 * - Prints the phone / e-mail masked (last 4 characters).
 */
const { PrismaClient } = require("@prisma/client");
const { normalizePhone } = require("../utils/phone");

const mask = (v) => {
  if (!v) return "-";
  const at = v.indexOf("@");
  const local = at >= 0 ? v.slice(0, at) : v;
  return `•••${local.slice(-4)}${at >= 0 ? "@•••" : ""}`;
};

async function main() {
  const arg = String(process.argv[2] || "").trim();
  if (!arg) {
    console.error("Usage: node server/scripts/set-admin.js <phone or e-mail>");
    process.exitCode = 2;
    return;
  }
  const prisma = new PrismaClient();
  try {
    const where = arg.includes("@")
      ? { email: arg.toLowerCase() }
      : { phoneNumber: normalizePhone(arg) || "__no_match__" };
    const user = await prisma.user.findUnique({
      where,
      select: { id: true, displayName: true, email: true, phoneNumber: true, role: true, deletedAt: true },
    });
    if (!user) {
      console.error("No user found with that phone number or e-mail. Nothing changed.");
      process.exitCode = 1;
      return;
    }
    console.log(`User:    ${user.displayName} (id ${user.id})`);
    console.log(`E-mail:  ${mask(user.email)}   Phone: ${mask(user.phoneNumber)}`);
    console.log(`Current role: ${user.role}`);
    if (user.deletedAt) {
      console.error("This account was deleted. Nothing changed.");
      process.exitCode = 1;
      return;
    }
    if (user.role === "admin") {
      console.log("Already admin. Nothing changed.");
      return;
    }
    const updated = await prisma.user.update({ where: { id: user.id }, data: { role: "admin" }, select: { role: true } });
    console.log(`New role:     ${updated.role}`);
    console.log("Sign out and back in (or reload the app); the panel is at /admin.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(`Failed: ${err?.name || "Error"}${err?.code ? ` (${err.code})` : ""}`);
  process.exitCode = 1;
});
