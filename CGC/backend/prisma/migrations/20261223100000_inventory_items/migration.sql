-- Stores the client's Spruce inventory list: every item code with its
-- description, category and primary vendor code.
--
-- WHY
--
-- The client exported the list (December 2026) so the app can show which
-- vendor an item normally comes from. It is kept apart from "Product", whose
-- names are unique and carry the negotiated rates: many Spruce items share one
-- description and differ only by code. "vendorCode" is what Spruce prints and
-- has no foreign key, because the list names vendors that are not mapped to a
-- supplier yet, and items made in-house have none.
--
-- SAFETY
--
-- Additive: one new table, read and written only by the API's server-side
-- connection. Nothing existing changes. Browser roles get no access, as every
-- other table.

-- CreateTable
CREATE TABLE "InventoryItem" (
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT,
    "vendorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryItem_pkey" PRIMARY KEY ("code")
);

-- CreateIndex
CREATE INDEX "InventoryItem_vendorCode_idx" ON "InventoryItem"("vendorCode");

-- Lock down the new table: no policies for browser roles, as elsewhere.
ALTER TABLE public."InventoryItem" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."InventoryItem" FROM anon, authenticated;
