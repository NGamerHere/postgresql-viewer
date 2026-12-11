-- Postgres Studio table dump
-- Database: warehouse
-- Generated: 2026-12-11T07:26:34.416Z

SET statement_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SET check_function_bodies = false;

-- Table "analytics"."orders_id_seq"

CREATE SCHEMA IF NOT EXISTS "analytics";

CREATE SEQUENCE "analytics"."orders_id_seq"
  START WITH 1
  INCREMENT BY 1
  MINVALUE 1
  MAXVALUE 2147483647
  CACHE 1;
SELECT setval('"analytics"."orders_id_seq"', 3, true);