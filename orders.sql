-- Postgres Studio table dump
-- Database: warehouse
-- Generated: 2026-12-11T07:26:34.297Z

SET statement_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SET check_function_bodies = false;

-- Table "analytics"."orders"

CREATE SCHEMA IF NOT EXISTS "analytics";

CREATE SEQUENCE "analytics"."orders_id_seq"
  START WITH 1
  INCREMENT BY 1
  MINVALUE 1
  MAXVALUE 2147483647
  CACHE 1;

CREATE TABLE "analytics"."orders" (
  "id" integer NOT NULL DEFAULT nextval('analytics.orders_id_seq'::regclass),
  "note" text,
  CONSTRAINT "orders_pkey" PRIMARY KEY (id)
);

INSERT INTO "analytics"."orders" ("id", "note") VALUES
  ('1'::integer, 'n1'::text),
  ('2'::integer, 'n2'::text),
  ('3'::integer, 'n3'::text);


SELECT setval('"analytics"."orders_id_seq"', 3, true);