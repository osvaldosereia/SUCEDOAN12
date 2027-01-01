-- Quando o produto padrão de um tipo da cesta fica sem estoque ou inativo, a quantidade dele
-- passa para outro produto do mesmo tipo em vez de sumir da cesta.
-- Ordem da troca: o substituto marcado no Admin; mesma marca; a marca reserva do tipo (a mais barata);
-- outro produto com o mesmo primeiro nome (o mais barato). Sem nenhum, o produto fica onde está.

CREATE TABLE IF NOT EXISTS public.site_basket_fallback_brands (
  first_word text PRIMARY KEY,
  brand text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.site_basket_fallback_brands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.site_basket_fallback_brands FROM PUBLIC, anon, authenticated;
INSERT INTO public.site_basket_fallback_brands(first_word, brand) VALUES ('creme', 'colgate')
ON CONFLICT (first_word) DO UPDATE SET brand = EXCLUDED.brand, updated_at = now();

CREATE OR REPLACE FUNCTION public.sync_site_basket_type_after_product_unavailable_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_type record;
  v_candidate uuid;
  v_changed boolean := false;
  v_claims text;
  v_word text := lower(split_part(btrim(coalesce(NEW.name, '')), ' ', 1));
  v_brand text := lower(regexp_replace(coalesce(NEW.brand, ''), '\s+', '', 'g'));
  v_fallback text;
BEGIN
  IF OLD.stock IS NOT DISTINCT FROM NEW.stock
    AND OLD.is_active IS NOT DISTINCT FROM NEW.is_active THEN
    RETURN NEW;
  END IF;
  IF NEW.is_active IS TRUE AND coalesce(NEW.stock, 0) > 0 THEN
    RETURN NEW;
  END IF;

  SELECT lower(regexp_replace(fallback.brand, '\s+', '', 'g')) INTO v_fallback
  FROM public.site_basket_fallback_brands fallback
  WHERE fallback.first_word = v_word;

  BEGIN
    FOR v_type IN
      SELECT option.product_type_id AS type_id,
             coalesce(option.metadata ->> 'substitute_product_id', '') AS substitute_id,
             EXISTS (
               SELECT 1
               FROM public.site_basket_product_type_option_quantities quantity
               JOIN public.basket_templates basket ON basket.id = quantity.basket_id AND basket.is_active = true
               WHERE quantity.product_type_id = option.product_type_id
                 AND quantity.product_id = NEW.id
                 AND quantity.quantity > 0
             ) AS in_basket
      FROM public.site_basket_product_type_options option
      WHERE option.product_id = NEW.id
        AND EXISTS (
          SELECT 1
          FROM public.site_basket_product_type_quantities quantity
          JOIN public.basket_templates basket ON basket.id = quantity.basket_id AND basket.is_active = true
          WHERE quantity.product_type_id = option.product_type_id
            AND quantity.quantity > 0
        )
    LOOP
      v_candidate := NULL;
      IF v_type.in_basket THEN
        SELECT candidate.product_id INTO v_candidate
        FROM public.site_basket_product_type_options candidate
        JOIN public.products product ON product.id = candidate.product_id
        CROSS JOIN LATERAL (
          SELECT candidate.product_id::text = v_type.substitute_id AS is_substitute,
                 v_word <> '' AND lower(split_part(btrim(product.name), ' ', 1)) = v_word AS same_word,
                 lower(regexp_replace(coalesce(product.brand, ''), '\s+', '', 'g')) AS brand
        ) info
        WHERE candidate.product_type_id = v_type.type_id
          AND candidate.product_id <> NEW.id
          AND product.is_active IS TRUE
          AND coalesce(product.stock, 0) > 0
          AND (info.is_substitute OR info.same_word OR (v_brand <> '' AND info.brand = v_brand))
        ORDER BY info.is_substitute DESC,
                 (info.same_word AND v_brand <> '' AND info.brand = v_brand) DESC,
                 (info.same_word AND v_fallback IS NOT NULL AND info.brand = v_fallback) DESC,
                 (v_brand <> '' AND info.brand = v_brand) DESC,
                 product.price ASC NULLS LAST,
                 product.stock DESC,
                 candidate.sort_order,
                 candidate.product_id
        LIMIT 1;

        -- Sem troca possível: o produto continua na cesta para a loja decidir.
        IF v_candidate IS NULL THEN
          CONTINUE;
        END IF;

        INSERT INTO public.site_basket_product_type_option_quantities AS target
          (product_type_id, product_id, basket_id, quantity, updated_at)
        SELECT quantity.product_type_id, v_candidate, quantity.basket_id, quantity.quantity, now()
        FROM public.site_basket_product_type_option_quantities quantity
        WHERE quantity.product_type_id = v_type.type_id
          AND quantity.product_id = NEW.id
          AND quantity.quantity > 0
        ON CONFLICT (product_type_id, product_id, basket_id)
        DO UPDATE SET quantity = least(999, target.quantity + EXCLUDED.quantity), updated_at = now();
      ELSIF NOT EXISTS (
        SELECT 1
        FROM public.site_basket_product_type_options other
        WHERE other.product_type_id = v_type.type_id
          AND other.product_id <> NEW.id
      ) THEN
        CONTINUE;
      END IF;

      DELETE FROM public.site_basket_product_type_options
      WHERE product_type_id = v_type.type_id
        AND product_id = NEW.id;

      WITH ordered AS (
        SELECT option.product_id,
               row_number() OVER (
                 ORDER BY CASE WHEN option.product_id = v_candidate THEN 0 ELSE 1 END,
                          option.sort_order,
                          option.product_id
               ) - 1 AS next_order
        FROM public.site_basket_product_type_options option
        WHERE option.product_type_id = v_type.type_id
      )
      UPDATE public.site_basket_product_type_options option
      SET sort_order = ordered.next_order,
          metadata = (coalesce(option.metadata, '{}'::jsonb) - 'preferred')
            || jsonb_build_object('preferred', ordered.next_order = 0),
          updated_at = now()
      FROM ordered
      WHERE option.product_type_id = v_type.type_id
        AND option.product_id = ordered.product_id;

      v_changed := true;
    END LOOP;

    -- O site lê as cestas dos moldes: refaz os moldes a partir da grade.
    IF v_changed THEN
      v_claims := current_setting('request.jwt.claims', true);
      PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
      PERFORM public.site_admin_sync_basket_grid_public_projection_v1();
      PERFORM set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- A atualização do estoque não pode falhar por causa da cesta: nada muda e fica o aviso.
    IF v_changed THEN
      PERFORM set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    END IF;
    RAISE WARNING 'cesta_troca_automatica_falhou: % (%)', SQLERRM, NEW.id;
  END;

  RETURN NEW;
END;
$function$;
