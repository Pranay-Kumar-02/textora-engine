-- Share of the current stage that is done, from 0 to 1. NULL when it is not known
ALTER TABLE jobs ADD COLUMN progress REAL;
