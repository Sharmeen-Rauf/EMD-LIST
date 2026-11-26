-- ============================================================================
-- AeroDesk CRM — DEMO DATA ONLY Seed Script (Optional)
-- Pool-based Recipient Clusters:
--   PASSENGER pool: PAX-01..PAX-18 (IATA + Non-IATA combined, limit 165)
--   CARGO pool    : CGO-01..CGO-04 (Cargo only, limit 145)
-- NEVER commit real BSP-PK / TAAP / ACAAP agent data to the repository.
-- ============================================================================

DO $$
DECLARE
  v_pax_01 uuid;
  v_pax_02 uuid;
  v_cgo_01 uuid;
  v_agent_id uuid;
  v_batch_pax uuid;
  v_batch_cgo uuid;
  i int;
  d int;
BEGIN
  -- Create sample pool-scoped clusters (PAX-01..PAX-18 and CGO-01..CGO-04)
  FOR i IN 1..18 LOOP
    INSERT INTO public.clusters (pool, name, city, size_limit, whatsapp_ref)
    VALUES ('PASSENGER', 'PAX-' || lpad(i::text, 2, '0'), 'Multi-City', 165, 'BCC Batch PAX-' || lpad(i::text, 2, '0'))
    ON CONFLICT (pool, name) DO NOTHING;
  END LOOP;

  FOR i IN 1..4 LOOP
    INSERT INTO public.clusters (pool, name, city, size_limit, whatsapp_ref)
    VALUES ('CARGO', 'CGO-' || lpad(i::text, 2, '0'), 'Multi-City', 145, 'BCC Batch CGO-' || lpad(i::text, 2, '0'))
    ON CONFLICT (pool, name) DO NOTHING;
  END LOOP;

  SELECT id INTO v_pax_01 FROM public.clusters WHERE pool = 'PASSENGER' AND name = 'PAX-01';
  SELECT id INTO v_pax_02 FROM public.clusters WHERE pool = 'PASSENGER' AND name = 'PAX-02';
  SELECT id INTO v_cgo_01 FROM public.clusters WHERE pool = 'CARGO' AND name = 'CGO-01';

  -- Insert 30 fake IATA demo agents into PAX-01 & PAX-02
  FOR i IN 1..30 LOOP
    INSERT INTO public.agents (list, code, name, city, agent_type, contact_person, phone, final_status, cluster_id)
    VALUES (
      'IATA',
      '27-3 DEMO-' || lpad(i::text, 3, '0'),
      'Demo Skyline Travels #' || i,
      CASE WHEN i % 2 = 0 THEN 'Karachi' ELSE 'Lahore' END,
      CASE WHEN i % 2 = 0 THEN 'HE' ELSE 'AE' END,
      'Demo Contact ' || i,
      '+92 300 100' || lpad(i::text, 4, '0'),
      CASE WHEN i <= 26 THEN 'Active' WHEN i <= 28 THEN 'Doubtful' ELSE 'Dead' END,
      CASE WHEN i <= 15 THEN v_pax_01 WHEN i <= 26 THEN v_pax_02 ELSE NULL END
    )
    ON CONFLICT (list, code) DO NOTHING
    RETURNING id INTO v_agent_id;

    IF v_agent_id IS NOT NULL THEN
      INSERT INTO public.agent_contacts (agent_id, list, cluster_id, source_cluster_name, email, phone, contact_person, is_primary, final_status)
      VALUES (
        v_agent_id,
        'IATA',
        CASE WHEN i <= 15 THEN v_pax_01 WHEN i <= 26 THEN v_pax_02 ELSE NULL END,
        CASE WHEN i <= 15 THEN 'PAX-01' WHEN i <= 26 THEN 'PAX-02' ELSE '' END,
        'demo.iata' || i || '@example.pk',
        '+92 300 100' || lpad(i::text, 4, '0'),
        'Demo Contact ' || i,
        true,
        CASE WHEN i <= 26 THEN 'Active' WHEN i <= 28 THEN 'Doubtful' ELSE 'Dead' END
      );

      IF i <= 18 THEN
        INSERT INTO public.emds (emd_number, agent_id, cluster_id, list, airline, reference_awb, amount, currency, issue_date, valid_until, status, remarks)
        VALUES (
          '214-900000' || lpad(i::text, 4, '0'),
          v_agent_id,
          CASE WHEN i <= 15 THEN v_pax_01 ELSE v_pax_02 END,
          'IATA',
          CASE WHEN i % 3 = 0 THEN 'EK - Emirates' WHEN i % 3 = 1 THEN 'PK - PIA' ELSE 'QR - Qatar Airways' END,
          'PNR' || lpad(i::text, 3, '0'),
          35000 + (i * 2500),
          'PKR',
          current_date - 45,
          CASE WHEN i <= 3 THEN current_date - 2 WHEN i <= 8 THEN current_date + 4 ELSE current_date + 65 END,
          CASE WHEN i <= 12 THEN 'Active' WHEN i <= 15 THEN 'Used' ELSE 'Refunded' END,
          'Demo EMD record'
        )
        ON CONFLICT (emd_number, list) DO NOTHING;
      END IF;
    END IF;
  END LOOP;

  -- Insert 15 fake Non-IATA demo agents sharing PAX-01 (demonstrates mixed IATA + Non-IATA cluster!)
  FOR i IN 1..15 LOOP
    INSERT INTO public.agents (list, code, name, city, region_zone, agent_type, contact_person, phone, final_status, cluster_id)
    VALUES (
      'NON_IATA',
      'NI-DEMO-' || lpad(i::text, 3, '0'),
      'Demo Crescent Tours #' || i,
      'Karachi',
      'South',
      'Associate',
      'Non-IATA Rep ' || i,
      '+92 321 200' || lpad(i::text, 4, '0'),
      CASE WHEN i <= 13 THEN 'Active' ELSE 'Doubtful' END,
      CASE WHEN i <= 13 THEN v_pax_01 ELSE NULL END
    )
    ON CONFLICT (list, code) DO NOTHING
    RETURNING id INTO v_agent_id;

    IF v_agent_id IS NOT NULL THEN
      INSERT INTO public.agent_contacts (agent_id, list, cluster_id, source_cluster_name, email, phone, contact_person, is_primary, final_status)
      VALUES (
        v_agent_id,
        'NON_IATA',
        CASE WHEN i <= 13 THEN v_pax_01 ELSE NULL END,
        CASE WHEN i <= 13 THEN 'PAX-01' ELSE '' END,
        'demo.niata' || i || '@example.pk',
        '+92 321 200' || lpad(i::text, 4, '0'),
        'Non-IATA Rep ' || i,
        true,
        CASE WHEN i <= 13 THEN 'Active' ELSE 'Doubtful' END
      );
    END IF;
  END LOOP;

  -- Insert 12 fake Cargo companies (each with 2 email recipients in CGO-01)
  FOR i IN 1..12 LOOP
    INSERT INTO public.agents (list, code, name, company_group_key, city, region_zone, class, contact_person, designation, phone, final_status, cluster_id)
    VALUES (
      'CARGO',
      'ACAAP-DEMO-' || lpad(i::text, 3, '0'),
      'Demo Sialkot Freight Co #' || i,
      'mem:acaap-demo-' || lpad(i::text, 3, '0'),
      'Sialkot',
      'Region A',
      'Corporate',
      'Cargo Lead ' || i,
      'Operations Manager',
      '+92 52 300' || lpad(i::text, 4, '0'),
      'Active',
      v_cgo_01
    )
    ON CONFLICT (list, code) DO NOTHING
    RETURNING id INTO v_agent_id;

    IF v_agent_id IS NOT NULL THEN
      INSERT INTO public.agent_contacts (agent_id, list, cluster_id, source_cluster_name, email, phone, contact_person, designation, is_primary, final_status)
      VALUES
        (v_agent_id, 'CARGO', v_cgo_01, 'CGO-01', 'cargo1.' || i || '@example.pk', '+92 52 300' || lpad(i::text, 4, '0'), 'Cargo Lead ' || i, 'Operations Manager', true, 'Active'),
        (v_agent_id, 'CARGO', v_cgo_01, 'CGO-01', 'cargo2.' || i || '@example.pk', '+92 333 300' || lpad(i::text, 4, '0'), 'Export Desk ' || i, 'Export Coordinator', false, 'Active');

      INSERT INTO public.emds (emd_number, agent_id, cluster_id, list, airline, reference_awb, amount, currency, issue_date, valid_until, status, remarks)
      VALUES (
        '176-800000' || lpad(i::text, 4, '0'),
        v_agent_id,
        v_cgo_01,
        'CARGO',
        'EK - Emirates',
        '176-1234' || lpad(i::text, 4, '0'),
        450 + (i * 50),
        'USD',
        current_date - 20,
        current_date + (CASE WHEN i <= 3 THEN 5 ELSE 75 END),
        'Active',
        'Demo Cargo AWB EMD'
      )
      ON CONFLICT (emd_number, list) DO NOTHING;
    END IF;
  END LOOP;

  -- Seed 30 days of historical daily_snapshots for trend charts
  FOR d IN 1..29 LOOP
    INSERT INTO public.daily_snapshots (snapshot_date, list, active_agents, clusters, active_emds, expiring_7d, expired, used, refunded, cancelled, posts_sent, posts_pending)
    VALUES
      (current_date - d, 'IATA', 1940 + (d % 15), 18, 420 + (d * 2), 18 + (d % 8), 32 + (d % 6), 190, 45, 12, 16 + (d % 3), 2 - (d % 3)),
      (current_date - d, 'NON_IATA', 730 + (d % 8), 18, 85 + (d % 10), 6 + (d % 4), 11, 40, 10, 4, 16 + (d % 3), 2 - (d % 3)),
      (current_date - d, 'CARGO', 310 + (d % 5), 4, 145 + (d % 12), 9 + (d % 4), 14, 68, 16, 5, 3 + (d % 2), 1 - (d % 2))
    ON CONFLICT (snapshot_date, list) DO NOTHING;
  END LOOP;

  -- Seed today's sample post batches (Passenger -> PAX clusters, Cargo -> CGO clusters)
  INSERT INTO public.post_batches (post_date, channel, title, body)
  VALUES (current_date, 'PASSENGER', 'Demo Passenger Update', 'Daily Active EMD List — Passenger Channel (18 clusters)')
  RETURNING id INTO v_batch_pax;

  INSERT INTO public.post_batches (post_date, channel, title, body)
  VALUES (current_date, 'CARGO', 'Demo Cargo Update', 'Daily Active EMD List — Cargo Channel (4 clusters)')
  RETURNING id INTO v_batch_cgo;

  INSERT INTO public.post_deliveries (batch_id, cluster_id, pool, status, sent_at)
  VALUES
    (v_batch_pax, v_pax_01, 'PASSENGER', 'Sent', now()),
    (v_batch_cgo, v_cgo_01, 'CARGO', 'Sent', now())
  ON CONFLICT (batch_id, cluster_id) DO NOTHING;
END $$;
