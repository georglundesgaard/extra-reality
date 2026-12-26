-- A resubmit during tick execution updates the same pending row in place (see
-- WorldRepo.replaceOrders' ON CONFLICT DO UPDATE). Without a revision counter,
-- markOrdersExecuted could stamp executed_tick on a row whose payload was replaced
-- after the scheduler read it but before it committed -- destroying the new order
-- without ever having run it. revision lets saveTick's UPDATE target the exact
-- (id, revision) the scheduler actually read.
ALTER TABLE orders ADD COLUMN revision INT NOT NULL DEFAULT 0;
