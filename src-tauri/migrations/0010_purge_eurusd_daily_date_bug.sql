-- One-time purge of daily EURUSD candles stored with the pre-fix OANDA UTC
-- offset bug (dates one day behind). This used to run unconditionally on
-- every app launch as plain code in setup(), silently re-truncating history
-- to the last 500 re-synced bars forever. Moving it into the versioned
-- migration system makes it run exactly once.
DELETE FROM candles_v3 WHERE symbol='EURUSD' AND timeframe='D';
