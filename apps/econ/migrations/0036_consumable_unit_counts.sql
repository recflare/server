-- Consumable counts are in the ITEM'S OWN UNIT, not purchases. A potion's row holds the seconds
-- of effect left: the client meters a running consumable out of it, posting
-- `consume { DeltaCount: 60 }` once a minute and ending it ("Count is 0") when it is spent.
-- One unit of an item is its catalog `Count` (static/consumables.json): 120/300 for a potion,
-- 30-600 for a TLA effect, 259200 for a hair dye, 3 for film, 100 for a KO item, 1 for food,
-- grenades and a Room Boost. Until now every grant added 1, so a potion lasted one second.
-- `grantConsumable` now adds units x that Count; this converts the rows already held.
--
-- Also undoes 0035, a server-side potion timer that was the wrong fix: the client times a
-- potion itself, from this count. Its index goes first, as SQLite cannot drop an indexed column.

DROP INDEX IF EXISTS idx_consumable_active_until;
ALTER TABLE consumable DROP COLUMN active_until;
ALTER TABLE consumable DROP COLUMN activated_by_roomie;

-- Rows 0035 kept at count 0 for a running potion: used up, so gone.
DELETE FROM consumable WHERE count <= 0;

-- Every remaining row of a multi-count item holds whole purchases (grants added 1 each and a
-- consume took 1, or deleted the row), so scale it to the item's unit. Generated from
-- static/consumables.json: every desc whose Count is above 1.
UPDATE consumable
SET count = count * CASE consumable_item_desc
    WHEN '-Hs8LKjsnki32cArSNkrZg' THEN 120
    WHEN '-_z059px6k-Czw7EN2lUQg' THEN 120
    WHEN '-hy0qD-iUk-v4NHxNzanmg' THEN 120
    WHEN '0DsHcPhR_Eybn53UxKJhJw' THEN 120
    WHEN '0H2JHGPfWkOrp3OqmzTbCw' THEN 120
    WHEN '0OBbfWG8K0WXU3L7rKzC8g' THEN 120
    WHEN '0i96q5qUKES0qxCfg09enA' THEN 300
    WHEN '0m6SBq3Tb0qLSqPiSQGjTw' THEN 120
    WHEN '0rWm6rJbtE6BabKjSYomtg' THEN 300
    WHEN '1Ecr8WLJ3EOrZ6tKXPiaTw' THEN 120
    WHEN '1Oofd42piUyOkHM4zYvIMA' THEN 120
    WHEN '1R5lLkmx3E-KLz-72ZnmrA' THEN 120
    WHEN '1c0Djlp090uBDczEobYNQw' THEN 3
    WHEN '3R1bzI35fkChoFFRFbponQ' THEN 259200
    WHEN '3X15ux_52E65OlG9Ap5qng' THEN 120
    WHEN '464mynPiTkuhQ96sslTK_Q' THEN 120
    WHEN '4L3JoaqkAUa1kz98nciPXw' THEN 259200
    WHEN '4QE7muL200qFWlLpONubXg' THEN 120
    WHEN '4cjNWabvtkyAGtVyiv4rtg' THEN 123
    WHEN '4hbiwdv6kEmYFg-0FJnOnQ' THEN 300
    WHEN '50oCPkzd3EerBd7nYNdkCw' THEN 604799
    WHEN '51QioN3nEkiMAvs7lVCX5Q' THEN 120
    WHEN '5AJin8T2iEG7BzOPOgx2HA' THEN 100
    WHEN '5Ugg8k19n0WH8GPFCDWTCQ' THEN 259200
    WHEN '5lnH1gMAVUqlsrbRTx3CLA' THEN 100
    WHEN '5woPnvaIh0y-OBRVzSA72A' THEN 120
    WHEN '66vAutjbAEKyj62CKhVdTQ' THEN 100
    WHEN '6SyCoJCgo0Wd6qlPlnMOtg' THEN 3
    WHEN '6VRjI-l1ZUqo374p5u9gvQ' THEN 120
    WHEN '7BT0ikVRZEGJVbzIW5amwQ' THEN 120
    WHEN '7gZZRhGn-0mAsyS_5ABt-g' THEN 120
    WHEN '7so2wAyABEOSfqa4L-mMFQ' THEN 120
    WHEN '7v19V13Lbk6hTDCCrfGJqg' THEN 120
    WHEN '7vFqG13RTEyDCdZ1JP7yig' THEN 120
    WHEN '8Pk0wkkuLUe_U5euqxlGQw' THEN 600
    WHEN '8edeesAc5kK5CKz1id0yiQ' THEN 120
    WHEN '8vlVslaWaUyFS-iDHhxW9g' THEN 259200
    WHEN '9ERQiD6Fk0KhhJ9m_0Wyvw' THEN 300
    WHEN '9bKqVl6ACUuYppTsAWsqMw' THEN 120
    WHEN '9jwsy-DaXEWbKvSlSfFctw' THEN 120
    WHEN 'A5M-yf9tgUihq1uab3v58g' THEN 3
    WHEN 'AQTYAh1it0GIGdgGO5sUHQ' THEN 259200
    WHEN 'AnNwczKIrUi41xNFFIUGXQ' THEN 120
    WHEN 'At6lXJ68Pk-5s8sMJEmI3w' THEN 120
    WHEN 'Av-wvjXvvkmNVSz7ZZnTiA' THEN 100
    WHEN 'AxFMWneKtke5NHQbPZp-bQ' THEN 120
    WHEN 'BL77xHFO0kKjePhWF1Wt8g' THEN 120
    WHEN 'BLYm-7BfVUSoV3F8HwCCig' THEN 120
    WHEN 'BQ-ENSFq102A351ZnAnpIw' THEN 120
    WHEN 'BVLRD0sm70O5OYUng-ZHWw' THEN 120
    WHEN 'Bl7mZA0XZE-LfdTsymfRAg' THEN 300
    WHEN 'Bnmt_rBOHUSFSYvjcVIUWA' THEN 120
    WHEN 'CjMwpdGa7UylOCjVBSDSpQ' THEN 120
    WHEN 'ClU5fgW4Z0eIJ3Ny7KMu_Q' THEN 120
    WHEN 'D_AG6Lo2Xk2u8L4R1bmzfQ' THEN 120
    WHEN 'D_XWuFz0SkS8DccR62mIYw' THEN 300
    WHEN 'DmJI_tQt30G33uh6PRDyeA' THEN 120
    WHEN 'E1o2EuLIdk2vZYFyn3dAWg' THEN 120
    WHEN 'E7BBo2iNCkaidaAtQ574vQ' THEN 120
    WHEN 'EA4phj8UOk2TCTCjzaBOeA' THEN 120
    WHEN 'EAhk3ZZdXEmH5wRAXXT24Q' THEN 100
    WHEN 'ECLaHwMNMUiYn8uqRN5gwQ' THEN 120
    WHEN 'EG-Oe4d5ek-U_Btj-MxixA' THEN 1200
    WHEN 'ELjo2q4UU061pTdFfnHu3g' THEN 120
    WHEN 'EQ8Her7iI0CMGoGmDJZynw' THEN 120
    WHEN 'ERI003ZkCU-1qa2DsRe0hg' THEN 120
    WHEN 'E_enm39Jt06TIgZoSLV45g' THEN 120
    WHEN 'Ey5qYC2m4Uil9Z0v3l-Vtw' THEN 3
    WHEN 'F9uqfAXrWkCCK_NB8bGjCg' THEN 120
    WHEN 'FLDR_VT7LEyQW4xv3j7TRA' THEN 300
    WHEN 'FWfhqEmgqUCqH_EkQcJEQw' THEN 120
    WHEN 'FzbpW9O7rUSwbfsUmuurPg' THEN 120
    WHEN 'GXfViztjXkG25fIAPmPSbA' THEN 120
    WHEN 'GcI1XhWA8064rcg3w1V8vQ' THEN 120
    WHEN 'GeQzAVAPuUi8K4ahQjUlOw' THEN 120
    WHEN 'HGcgUIIJiE2hGqU2T971yg' THEN 300
    WHEN 'HNKCWklytEmVLLsAjRS1TQ' THEN 120
    WHEN 'Hh_O_RejGE-_PubyM8xHaw' THEN 259200
    WHEN 'ICPdYmweTk62FX9nDRC-dQ' THEN 120
    WHEN 'IKzq8hmVmEOezBi4wzUqUw' THEN 120
    WHEN 'Il4VmrnjDkqjmjzddqoIEw' THEN 3
    WHEN 'IzIzscyeSUOuspe91uNfeQ' THEN 120
    WHEN 'J1AbfPtAVke72_RXkk_1Hg' THEN 180
    WHEN 'J1WqFNUWo0OBi4LGKPDHWw' THEN 100
    WHEN 'JZo9TVG0MEGk2gruulKlFg' THEN 120
    WHEN 'JdJYXGtu2UygKKpFWzEzJg' THEN 120
    WHEN 'Js6_Yphf5k6nWgqSJzzYPw' THEN 300
    WHEN 'JwJeh15cjkOc9WWaGRibDQ' THEN 259200
    WHEN 'KA5qo9XTPkad-iUBsPIGug' THEN 120
    WHEN 'KECVi2B3VUqQrFQ6YX80Cg' THEN 120
    WHEN 'Ka_PB8tDBEi69z3XlD4Rwg' THEN 120
    WHEN 'KhY6-JCl8kGJ0A6PAcSn3Q' THEN 120
    WHEN 'Ki1s3zSN2EO9IiCttnT8Lg' THEN 120
    WHEN 'LHds4upbnUOkJw-f_gjQHg' THEN 120
    WHEN 'LVz99cbYr0aIiLJHKPBr2w' THEN 120
    WHEN 'LZMcz08aNUy8C4VwBpn4hg' THEN 120
    WHEN 'L_PLBtCfBkqpADL7UnueIQ' THEN 600
    WHEN 'Ljh4t6ss4EeSOy0V8zCzrQ' THEN 300
    WHEN 'M0fnlECdWUCgNqZJQFaEQg' THEN 600
    WHEN 'M2ULT2W_a0yoKGaZqf83dA' THEN 120
    WHEN 'M_BqF21kO0SIB4Q15SItdw' THEN 300
    WHEN 'MigRMppi4kayh_rTGBl5gQ' THEN 120
    WHEN 'MsmRI2H81keyXxP9xh-nFA' THEN 120
    WHEN 'N0zoHNVfZEm1_9NH0lDy-Q' THEN 120
    WHEN 'NCiLpeCUq0aLUvxvA9vfKw' THEN 120
    WHEN 'NYoDF5n470SRsDYn-xE6Eg' THEN 120
    WHEN 'Oo3p_x7z_UGAGbNNMJgS9w' THEN 600
    WHEN 'P1kCuPlRc0-NAg6JUlEH_g' THEN 259200
    WHEN 'P7HixsdkskmzgFMdFJ-WdA' THEN 259200
    WHEN 'Pvw7WOU0_kKsacUeIMK6jw' THEN 120
    WHEN 'Q3SnzwpiNES5R5yHmzBRHw' THEN 120
    WHEN 'QntqC77RPESIOAH5OkT6Jg' THEN 120
    WHEN 'QsCPkdSUHEWEPHaO4gTwwg' THEN 120
    WHEN 'QvgY2SKmlkqx82wd5NqKuQ' THEN 120
    WHEN 'RTVV7Qt-806ZHrhkNeTAkw' THEN 120
    WHEN 'S9dvbaYzg0ijfPsLK1pNaQ' THEN 120
    WHEN 'STFKahjHJ0SQJPfoDe4S1g' THEN 259200
    WHEN 'SorPtBIrNkGgWklBpIbvwA' THEN 120
    WHEN 'SsaHNZHQY0yxAvdQTo9PKA' THEN 300
    WHEN 'SyLM1yQrOUGk5yuwPs4q0A' THEN 120
    WHEN 'T2MAdKquaUOk6FdmZZYGsw' THEN 120
    WHEN 'T9HoYgysukS4Xeyf-m5wPw' THEN 300
    WHEN 'To0OycJh-kqP6BT6JsyQbQ' THEN 120
    WHEN 'Tpxqe_lycUelySRHM8B0Vw' THEN 120
    WHEN 'U38Qe6rhEk6mFvArHfYjng' THEN 100
    WHEN 'U5nrDVFgPEqkmpupl-SmeQ' THEN 120
    WHEN 'U8_Wt1MjR0iGMyQVX41Cug' THEN 120
    WHEN 'UAOH6ccEbEmehJg8XW_D8w' THEN 259200
    WHEN 'UBJNdf3A80m687f-uofHgA' THEN 120
    WHEN 'UGhIimwgYU26CrwHiwggmg' THEN 120
    WHEN 'UGvswdZAh0qffes5OJGuaw' THEN 300
    WHEN 'UIceDOECBUSqqsv2mXfPNw' THEN 300
    WHEN 'UK2Y8MhhuU-Rv57MYTGlpw' THEN 120
    WHEN 'UM_J2fFTgUSpCKzZy-UJ5Q' THEN 120
    WHEN 'UfsEA_vnPU653zSAf6GkzA' THEN 120
    WHEN 'Ul4XzQfKs0eL9g5grD29lw' THEN 120
    WHEN 'VApPybL5PEKX313c1tMAkw' THEN 120
    WHEN 'VQSgL2pTLkWx4B3kwYG7UA' THEN 120
    WHEN 'VhFHDcOaC0qh_g97EQ2qZA' THEN 120
    WHEN 'Vtijs9eRqESubnA1WyY2wA' THEN 120
    WHEN 'WMQ3Ug_vk0mq70BEw68lOw' THEN 300
    WHEN 'WcvKPue3302oHRmi_Zi0bQ' THEN 120
    WHEN 'WvG_vT-urk6K8WzZLqAU7g' THEN 300
    WHEN 'X-V7c6fJdUuNVwKHnuBplg' THEN 600
    WHEN 'X4M48quTBESgPUr-V76cKw' THEN 120
    WHEN 'XOZcxx-Klkyhe-MDbTqiwA' THEN 100
    WHEN 'Xflnr2Y2Fk6AhbLOCwHPDw' THEN 10
    WHEN 'XmDbvM96r0Kg1saPIZDeWA' THEN 120
    WHEN 'XnX54CYJG06z5vhAH1NhAg' THEN 600
    WHEN 'Xpukw6yTB0yAqLrL7z6EvA' THEN 120
    WHEN 'YEfbJTnsR0yT_p7e7tb_kQ' THEN 120
    WHEN 'YVs2yNueQ0ifwd1cBorxQA' THEN 120
    WHEN 'YaVzcoefhk6zjbNDELLx8A' THEN 259200
    WHEN 'Yv22T4bNCU-NPxmFBV6kBg' THEN 120
    WHEN 'ZmK9O7oS5U-uPZPNKOl9Hw' THEN 300
    WHEN 'Zq0KbkV62EmaNgEVIhPvhw' THEN 120
    WHEN 'ZtZnYBpKkECJlhHmkj4MiA' THEN 100
    WHEN 'ZwL8-koZM0u3vOQ_f-GeVA' THEN 120
    WHEN 'ZzDMfANTpEC3qQCoI2P4fw' THEN 120
    WHEN '_Nq1QFOzIkOhs7lHasEFCA' THEN 300
    WHEN '_cRsmTV_XU2HWJuagH6Ewg' THEN 120
    WHEN '_i-jt-7WEkCy2shC3V9zSw' THEN 120
    WHEN '_i65uLMFuEqmwtuDZ_CU1A' THEN 120
    WHEN '_ydVwnuSu0Kr7TSgYQhLHw' THEN 120
    WHEN 'aoVEeXj2AECMoNLI6AOQgA' THEN 120
    WHEN 'aupZuq0910-MldHUjzs56Q' THEN 120
    WHEN 'axjldPV9d0-FM9dQVtY2gQ' THEN 1200
    WHEN 'b6vN037WZk2_-8hG6QhBNg' THEN 30
    WHEN 'bAhfwpEyoUesuRL6cMWbSA' THEN 120
    WHEN 'b_Qy2qSaAk-y9hPifWdSyQ' THEN 120
    WHEN 'bbdq1PSnt0aE_ZbyysmXZw' THEN 120
    WHEN 'biRWJN8Cu0ifUvp7KkZfzA' THEN 120
    WHEN 'boQ57RlZFU-aOpXKh3OqJg' THEN 120
    WHEN 'boWN4W7lCUmzB5krucWOJg' THEN 120
    WHEN 'bpzzquf-1kqiosGSIU5qkQ' THEN 120
    WHEN 'c0JTmcLqfUmt_omKcy_m8A' THEN 3
    WHEN 'crm1GFtnyEKLzDsmH-tgQA' THEN 120
    WHEN 'dK7kd1kV2kaCGH9_myynWg' THEN 300
    WHEN 'dllFGmnpWEmYLh69_S-12w' THEN 120
    WHEN 'dpklSzEjg0G5eYGEkDPdoA' THEN 120
    WHEN 'eJH9ikh52UugsRILsf5UFg' THEN 360
    WHEN 'eJh_BQ5y4UWwiMJzBKcwMQ' THEN 259200
    WHEN 'eTJV2BHWLk2aljWQdqeGYA' THEN 600
    WHEN 'ezXpIwRdZEqYcFR9Afub7A' THEN 300
    WHEN 'fav7arAq90-P8rGrQEZe_w' THEN 120
    WHEN 'fdYScUPePkuvWAJRunv5xQ' THEN 120
    WHEN 'frOMH6WxDEG1fBqC4_83vg' THEN 3
    WHEN 'g3kxdlJv5kO8PuBXveM48w' THEN 100
    WHEN 'gMi1xlc2z0Oi3wqpDnxZjw' THEN 300
    WHEN 'hBbOErjOR0uMR_IOkTtFIw' THEN 120
    WHEN 'hHrV2AkxrkqQcRiBVP1uVA' THEN 120
    WHEN 'hTbFiYVzxE6-cUuRr82x4g' THEN 120
    WHEN 'hbDQgf726EiE7aQt1kxnNA' THEN 120
    WHEN 'hmUhIVIXlkShplY3x8V4ag' THEN 120
    WHEN 'iEtWDLmv7ES87J4NE_TGJQ' THEN 259200
    WHEN 'iLluVZGwIUCBfJ0losaniQ' THEN 120
    WHEN 'iRw_mIuu3kuNBaFXoJKtJw' THEN 120
    WHEN 'iXQTNWDDlU6zCzhJE0nWEg' THEN 120
    WHEN 'idEuNma-R0OZEaXRuZlKIA' THEN 120
    WHEN 'ihg0hDD-okiAyuBom1oT9g' THEN 300
    WHEN 'inIuPzhhOEmz1RI8mZtSLg' THEN 259200
    WHEN 'jA3zzS31zEitBxtRCk7oew' THEN 259200
    WHEN 'jNDJQ77wXkql5UTeuALXQg' THEN 300
    WHEN 'jaR2RV2Co0-TnRJyUfbgKA' THEN 300
    WHEN 'jckF-DOdKE-5D0O5335bCQ' THEN 120
    WHEN 'jjXvKspiC0S45kf3BOCuqw' THEN 10
    WHEN 'kPumLJAnIU22o927D2t8Lg' THEN 120
    WHEN 'lag2tZyB90W04lQ7ol4vMw' THEN 120
    WHEN 'm0bVLwWGj0GuIBSb6wCk6Q' THEN 3
    WHEN 'm1biovlwwUCyLgKv7frAzw' THEN 120
    WHEN 'mL3zCEuy2UWZxAV4V-OsMA' THEN 3
    WHEN 'mUIirXGo40myA4k9yfq9Ww' THEN 120
    WHEN 'mlYYLWqM9EekuPMFgcj6jA' THEN 120
    WHEN 'mzQRH9-YD0-X3w2gWBGF7w' THEN 600
    WHEN 'n4FbRIRe_Em4yBzRFamLiw' THEN 120
    WHEN 'nQz-sFEnFkmMSBxAiwlyrQ' THEN 120
    WHEN 'ntm3_I2250OayXuWXKrlpg' THEN 120
    WHEN 'o0hG5O_eaUO0R8vPyW-Hvg' THEN 259200
    WHEN 'o9nBnY2gZEiJg-3PJNlmJQ' THEN 120
    WHEN 'oDgzA0t89kWM-5wzmai6Rw' THEN 10
    WHEN 'oG7CdvW7p0-S8sVe9w5vRw' THEN 3
    WHEN 'of4oShuvX02ELlQEjuSNSw' THEN 120
    WHEN 'oxq2FxA4QEuJQ8EH3JyNJA' THEN 120
    WHEN 'p3DtCVyLLkexyxJm-sJBzQ' THEN 300
    WHEN 'q3I2LGzjqU-932USvJDCnQ' THEN 120
    WHEN 'q4t9zUKxtkCEgHFmXfrMGw' THEN 100
    WHEN 'q8DE-OmoL0--b5gFgS6uiQ' THEN 120
    WHEN 'qpqqyTODgEq25M0A20aMwA' THEN 120
    WHEN 'qrvaDMznaEWfmGsnd90E1w' THEN 300
    WHEN 'qzhz51DFzk6f18enauXYzQ' THEN 120
    WHEN 'r4MXh7chAUahRB97ujsgsw' THEN 300
    WHEN 'rLXm9-Nuz0GHTfZHn4uDJQ' THEN 120
    WHEN 'rwNxqYJkBU29TvMyOekcSg' THEN 120
    WHEN 's2pxukIEt0uDeGVJmZayOw' THEN 259200
    WHEN 's9SmYVytgUGyhm5QzG-nXQ' THEN 120
    WHEN 'sIxmxH4QOkOywSqbprrXWQ' THEN 120
    WHEN 'sJ18vxgV2UmdXUn0H8kf9Q' THEN 120
    WHEN 'sQTKYtB0CUCs8SEqtdB24A' THEN 120
    WHEN 'sYUm4FeWcEu4GhZ5j6Ozhg' THEN 120
    WHEN 'sqWDt8h6z0edpKKbrs47BA' THEN 120
    WHEN 'szXfWMZZ9E2_KlAJUCyFpA' THEN 120
    WHEN 't5-kXqrsnk-Fstoij5NXKg' THEN 120
    WHEN 't9RydJF9Y0mEVfwg8P7fgg' THEN 120
    WHEN 'tAAL2-eTDkeEsE8QNYt_TA' THEN 120
    WHEN 'tBGpwvu5Y0aQi4gCx7L8OA' THEN 120
    WHEN 'tCieqntK8UeZylRBjkAZpg' THEN 300
    WHEN 'tIMvEWO9VkWFFuC3o8oftw' THEN 120
    WHEN 'tSPl5ZGWcE-HXsBYuTnBrw' THEN 120
    WHEN 'tSXZ543Tg0yDba4jzq4MkA' THEN 120
    WHEN 'tcjonE1ElEe6Uqf5fRYDhA' THEN 120
    WHEN 'tjqr2qa7lEiG1FPAEOjOOA' THEN 900
    WHEN 'u8t2IdFZLUKgaj2onX3ayw' THEN 120
    WHEN 'uGVFydNSokCXFAmXu3aceQ' THEN 100
    WHEN 'uwmFf9R2GESdLwhij-SiQg' THEN 120
    WHEN 'vCreu4WHgECfpxtsKI27IA' THEN 120
    WHEN 'vXL0rrAk70SFxJlaJk0uqQ' THEN 259200
    WHEN 'vbop0XlSb0K8Gtg-DTTB5A' THEN 120
    WHEN 'vfbN3F3_40SuEzx-4ehbSw' THEN 120
    WHEN 'vwoL9Bo_nEq59nacwaNw8g' THEN 120
    WHEN 'w7KbLQHg60uIUsgHSFht5g' THEN 120
    WHEN 'wDTVvk8o3ke8lmWObz5EZg' THEN 120
    WHEN 'wYNE5Ld2SEWNhkc1aHxhLA' THEN 120
    WHEN 'wfi9QZxy0UCB4cQH03DQrg' THEN 120
    WHEN 'wx--2TPTdEuGAqLCjs9Qag' THEN 100
    WHEN 'wykSne2JOE6Co1ZUWZLAhg' THEN 120
    WHEN 'x9ntSHto50GpNWPwYCLUEg' THEN 259200
    WHEN 'xHOwjwpXd0GDkvBz2VqieA' THEN 120
    WHEN 'xRtKWR-D40GUW43R0EFpNg' THEN 259200
    WHEN 'xSBwLYY3jUaPkBwAKDmlKg' THEN 120
    WHEN 'xVsGTCJHwUWBwEl2EAuDHw' THEN 900
    WHEN 'xdvcC6ImUEqBuYczOmd75w' THEN 120
    WHEN 'xf8N5LJbAEGrk0IE2O8Gqw' THEN 120
    WHEN 'xr45B5QC4EyKXThtwZto_A' THEN 259200
    WHEN 'xseLBCN-AE-vk-o7Q_LpPw' THEN 120
    WHEN 'y-2Bk9BZB0uzb5ZCAo9N2w' THEN 120
    WHEN 'yQPISrnNMU6yZm9s4oHoEQ' THEN 120
    WHEN 'yvqSbK2czkS2sUCRdrGaEw' THEN 100
    WHEN 'z1PL1Y_4FEuHyOp9etHt7w' THEN 300
    WHEN 'z69f5AFqMEGKcHRUg7iidg' THEN 120
    WHEN 'z7Ygbx3SfkulimiOxmrMig' THEN 120
    WHEN 'zVCWAhBPeEW663Rlt7n5Fg' THEN 120
    WHEN 'zYvz4ZhBr0O6g-hj4Mxh6w' THEN 120
    WHEN 'zvyPvdERRU2dBXhNdrDKsw' THEN 300
  END
WHERE consumable_item_desc IN (
  '-Hs8LKjsnki32cArSNkrZg',
  '-_z059px6k-Czw7EN2lUQg',
  '-hy0qD-iUk-v4NHxNzanmg',
  '0DsHcPhR_Eybn53UxKJhJw',
  '0H2JHGPfWkOrp3OqmzTbCw',
  '0OBbfWG8K0WXU3L7rKzC8g',
  '0i96q5qUKES0qxCfg09enA',
  '0m6SBq3Tb0qLSqPiSQGjTw',
  '0rWm6rJbtE6BabKjSYomtg',
  '1Ecr8WLJ3EOrZ6tKXPiaTw',
  '1Oofd42piUyOkHM4zYvIMA',
  '1R5lLkmx3E-KLz-72ZnmrA',
  '1c0Djlp090uBDczEobYNQw',
  '3R1bzI35fkChoFFRFbponQ',
  '3X15ux_52E65OlG9Ap5qng',
  '464mynPiTkuhQ96sslTK_Q',
  '4L3JoaqkAUa1kz98nciPXw',
  '4QE7muL200qFWlLpONubXg',
  '4cjNWabvtkyAGtVyiv4rtg',
  '4hbiwdv6kEmYFg-0FJnOnQ',
  '50oCPkzd3EerBd7nYNdkCw',
  '51QioN3nEkiMAvs7lVCX5Q',
  '5AJin8T2iEG7BzOPOgx2HA',
  '5Ugg8k19n0WH8GPFCDWTCQ',
  '5lnH1gMAVUqlsrbRTx3CLA',
  '5woPnvaIh0y-OBRVzSA72A',
  '66vAutjbAEKyj62CKhVdTQ',
  '6SyCoJCgo0Wd6qlPlnMOtg',
  '6VRjI-l1ZUqo374p5u9gvQ',
  '7BT0ikVRZEGJVbzIW5amwQ',
  '7gZZRhGn-0mAsyS_5ABt-g',
  '7so2wAyABEOSfqa4L-mMFQ',
  '7v19V13Lbk6hTDCCrfGJqg',
  '7vFqG13RTEyDCdZ1JP7yig',
  '8Pk0wkkuLUe_U5euqxlGQw',
  '8edeesAc5kK5CKz1id0yiQ',
  '8vlVslaWaUyFS-iDHhxW9g',
  '9ERQiD6Fk0KhhJ9m_0Wyvw',
  '9bKqVl6ACUuYppTsAWsqMw',
  '9jwsy-DaXEWbKvSlSfFctw',
  'A5M-yf9tgUihq1uab3v58g',
  'AQTYAh1it0GIGdgGO5sUHQ',
  'AnNwczKIrUi41xNFFIUGXQ',
  'At6lXJ68Pk-5s8sMJEmI3w',
  'Av-wvjXvvkmNVSz7ZZnTiA',
  'AxFMWneKtke5NHQbPZp-bQ',
  'BL77xHFO0kKjePhWF1Wt8g',
  'BLYm-7BfVUSoV3F8HwCCig',
  'BQ-ENSFq102A351ZnAnpIw',
  'BVLRD0sm70O5OYUng-ZHWw',
  'Bl7mZA0XZE-LfdTsymfRAg',
  'Bnmt_rBOHUSFSYvjcVIUWA',
  'CjMwpdGa7UylOCjVBSDSpQ',
  'ClU5fgW4Z0eIJ3Ny7KMu_Q',
  'D_AG6Lo2Xk2u8L4R1bmzfQ',
  'D_XWuFz0SkS8DccR62mIYw',
  'DmJI_tQt30G33uh6PRDyeA',
  'E1o2EuLIdk2vZYFyn3dAWg',
  'E7BBo2iNCkaidaAtQ574vQ',
  'EA4phj8UOk2TCTCjzaBOeA',
  'EAhk3ZZdXEmH5wRAXXT24Q',
  'ECLaHwMNMUiYn8uqRN5gwQ',
  'EG-Oe4d5ek-U_Btj-MxixA',
  'ELjo2q4UU061pTdFfnHu3g',
  'EQ8Her7iI0CMGoGmDJZynw',
  'ERI003ZkCU-1qa2DsRe0hg',
  'E_enm39Jt06TIgZoSLV45g',
  'Ey5qYC2m4Uil9Z0v3l-Vtw',
  'F9uqfAXrWkCCK_NB8bGjCg',
  'FLDR_VT7LEyQW4xv3j7TRA',
  'FWfhqEmgqUCqH_EkQcJEQw',
  'FzbpW9O7rUSwbfsUmuurPg',
  'GXfViztjXkG25fIAPmPSbA',
  'GcI1XhWA8064rcg3w1V8vQ',
  'GeQzAVAPuUi8K4ahQjUlOw',
  'HGcgUIIJiE2hGqU2T971yg',
  'HNKCWklytEmVLLsAjRS1TQ',
  'Hh_O_RejGE-_PubyM8xHaw',
  'ICPdYmweTk62FX9nDRC-dQ',
  'IKzq8hmVmEOezBi4wzUqUw',
  'Il4VmrnjDkqjmjzddqoIEw',
  'IzIzscyeSUOuspe91uNfeQ',
  'J1AbfPtAVke72_RXkk_1Hg',
  'J1WqFNUWo0OBi4LGKPDHWw',
  'JZo9TVG0MEGk2gruulKlFg',
  'JdJYXGtu2UygKKpFWzEzJg',
  'Js6_Yphf5k6nWgqSJzzYPw',
  'JwJeh15cjkOc9WWaGRibDQ',
  'KA5qo9XTPkad-iUBsPIGug',
  'KECVi2B3VUqQrFQ6YX80Cg',
  'Ka_PB8tDBEi69z3XlD4Rwg',
  'KhY6-JCl8kGJ0A6PAcSn3Q',
  'Ki1s3zSN2EO9IiCttnT8Lg',
  'LHds4upbnUOkJw-f_gjQHg',
  'LVz99cbYr0aIiLJHKPBr2w',
  'LZMcz08aNUy8C4VwBpn4hg',
  'L_PLBtCfBkqpADL7UnueIQ',
  'Ljh4t6ss4EeSOy0V8zCzrQ',
  'M0fnlECdWUCgNqZJQFaEQg',
  'M2ULT2W_a0yoKGaZqf83dA',
  'M_BqF21kO0SIB4Q15SItdw',
  'MigRMppi4kayh_rTGBl5gQ',
  'MsmRI2H81keyXxP9xh-nFA',
  'N0zoHNVfZEm1_9NH0lDy-Q',
  'NCiLpeCUq0aLUvxvA9vfKw',
  'NYoDF5n470SRsDYn-xE6Eg',
  'Oo3p_x7z_UGAGbNNMJgS9w',
  'P1kCuPlRc0-NAg6JUlEH_g',
  'P7HixsdkskmzgFMdFJ-WdA',
  'Pvw7WOU0_kKsacUeIMK6jw',
  'Q3SnzwpiNES5R5yHmzBRHw',
  'QntqC77RPESIOAH5OkT6Jg',
  'QsCPkdSUHEWEPHaO4gTwwg',
  'QvgY2SKmlkqx82wd5NqKuQ',
  'RTVV7Qt-806ZHrhkNeTAkw',
  'S9dvbaYzg0ijfPsLK1pNaQ',
  'STFKahjHJ0SQJPfoDe4S1g',
  'SorPtBIrNkGgWklBpIbvwA',
  'SsaHNZHQY0yxAvdQTo9PKA',
  'SyLM1yQrOUGk5yuwPs4q0A',
  'T2MAdKquaUOk6FdmZZYGsw',
  'T9HoYgysukS4Xeyf-m5wPw',
  'To0OycJh-kqP6BT6JsyQbQ',
  'Tpxqe_lycUelySRHM8B0Vw',
  'U38Qe6rhEk6mFvArHfYjng',
  'U5nrDVFgPEqkmpupl-SmeQ',
  'U8_Wt1MjR0iGMyQVX41Cug',
  'UAOH6ccEbEmehJg8XW_D8w',
  'UBJNdf3A80m687f-uofHgA',
  'UGhIimwgYU26CrwHiwggmg',
  'UGvswdZAh0qffes5OJGuaw',
  'UIceDOECBUSqqsv2mXfPNw',
  'UK2Y8MhhuU-Rv57MYTGlpw',
  'UM_J2fFTgUSpCKzZy-UJ5Q',
  'UfsEA_vnPU653zSAf6GkzA',
  'Ul4XzQfKs0eL9g5grD29lw',
  'VApPybL5PEKX313c1tMAkw',
  'VQSgL2pTLkWx4B3kwYG7UA',
  'VhFHDcOaC0qh_g97EQ2qZA',
  'Vtijs9eRqESubnA1WyY2wA',
  'WMQ3Ug_vk0mq70BEw68lOw',
  'WcvKPue3302oHRmi_Zi0bQ',
  'WvG_vT-urk6K8WzZLqAU7g',
  'X-V7c6fJdUuNVwKHnuBplg',
  'X4M48quTBESgPUr-V76cKw',
  'XOZcxx-Klkyhe-MDbTqiwA',
  'Xflnr2Y2Fk6AhbLOCwHPDw',
  'XmDbvM96r0Kg1saPIZDeWA',
  'XnX54CYJG06z5vhAH1NhAg',
  'Xpukw6yTB0yAqLrL7z6EvA',
  'YEfbJTnsR0yT_p7e7tb_kQ',
  'YVs2yNueQ0ifwd1cBorxQA',
  'YaVzcoefhk6zjbNDELLx8A',
  'Yv22T4bNCU-NPxmFBV6kBg',
  'ZmK9O7oS5U-uPZPNKOl9Hw',
  'Zq0KbkV62EmaNgEVIhPvhw',
  'ZtZnYBpKkECJlhHmkj4MiA',
  'ZwL8-koZM0u3vOQ_f-GeVA',
  'ZzDMfANTpEC3qQCoI2P4fw',
  '_Nq1QFOzIkOhs7lHasEFCA',
  '_cRsmTV_XU2HWJuagH6Ewg',
  '_i-jt-7WEkCy2shC3V9zSw',
  '_i65uLMFuEqmwtuDZ_CU1A',
  '_ydVwnuSu0Kr7TSgYQhLHw',
  'aoVEeXj2AECMoNLI6AOQgA',
  'aupZuq0910-MldHUjzs56Q',
  'axjldPV9d0-FM9dQVtY2gQ',
  'b6vN037WZk2_-8hG6QhBNg',
  'bAhfwpEyoUesuRL6cMWbSA',
  'b_Qy2qSaAk-y9hPifWdSyQ',
  'bbdq1PSnt0aE_ZbyysmXZw',
  'biRWJN8Cu0ifUvp7KkZfzA',
  'boQ57RlZFU-aOpXKh3OqJg',
  'boWN4W7lCUmzB5krucWOJg',
  'bpzzquf-1kqiosGSIU5qkQ',
  'c0JTmcLqfUmt_omKcy_m8A',
  'crm1GFtnyEKLzDsmH-tgQA',
  'dK7kd1kV2kaCGH9_myynWg',
  'dllFGmnpWEmYLh69_S-12w',
  'dpklSzEjg0G5eYGEkDPdoA',
  'eJH9ikh52UugsRILsf5UFg',
  'eJh_BQ5y4UWwiMJzBKcwMQ',
  'eTJV2BHWLk2aljWQdqeGYA',
  'ezXpIwRdZEqYcFR9Afub7A',
  'fav7arAq90-P8rGrQEZe_w',
  'fdYScUPePkuvWAJRunv5xQ',
  'frOMH6WxDEG1fBqC4_83vg',
  'g3kxdlJv5kO8PuBXveM48w',
  'gMi1xlc2z0Oi3wqpDnxZjw',
  'hBbOErjOR0uMR_IOkTtFIw',
  'hHrV2AkxrkqQcRiBVP1uVA',
  'hTbFiYVzxE6-cUuRr82x4g',
  'hbDQgf726EiE7aQt1kxnNA',
  'hmUhIVIXlkShplY3x8V4ag',
  'iEtWDLmv7ES87J4NE_TGJQ',
  'iLluVZGwIUCBfJ0losaniQ',
  'iRw_mIuu3kuNBaFXoJKtJw',
  'iXQTNWDDlU6zCzhJE0nWEg',
  'idEuNma-R0OZEaXRuZlKIA',
  'ihg0hDD-okiAyuBom1oT9g',
  'inIuPzhhOEmz1RI8mZtSLg',
  'jA3zzS31zEitBxtRCk7oew',
  'jNDJQ77wXkql5UTeuALXQg',
  'jaR2RV2Co0-TnRJyUfbgKA',
  'jckF-DOdKE-5D0O5335bCQ',
  'jjXvKspiC0S45kf3BOCuqw',
  'kPumLJAnIU22o927D2t8Lg',
  'lag2tZyB90W04lQ7ol4vMw',
  'm0bVLwWGj0GuIBSb6wCk6Q',
  'm1biovlwwUCyLgKv7frAzw',
  'mL3zCEuy2UWZxAV4V-OsMA',
  'mUIirXGo40myA4k9yfq9Ww',
  'mlYYLWqM9EekuPMFgcj6jA',
  'mzQRH9-YD0-X3w2gWBGF7w',
  'n4FbRIRe_Em4yBzRFamLiw',
  'nQz-sFEnFkmMSBxAiwlyrQ',
  'ntm3_I2250OayXuWXKrlpg',
  'o0hG5O_eaUO0R8vPyW-Hvg',
  'o9nBnY2gZEiJg-3PJNlmJQ',
  'oDgzA0t89kWM-5wzmai6Rw',
  'oG7CdvW7p0-S8sVe9w5vRw',
  'of4oShuvX02ELlQEjuSNSw',
  'oxq2FxA4QEuJQ8EH3JyNJA',
  'p3DtCVyLLkexyxJm-sJBzQ',
  'q3I2LGzjqU-932USvJDCnQ',
  'q4t9zUKxtkCEgHFmXfrMGw',
  'q8DE-OmoL0--b5gFgS6uiQ',
  'qpqqyTODgEq25M0A20aMwA',
  'qrvaDMznaEWfmGsnd90E1w',
  'qzhz51DFzk6f18enauXYzQ',
  'r4MXh7chAUahRB97ujsgsw',
  'rLXm9-Nuz0GHTfZHn4uDJQ',
  'rwNxqYJkBU29TvMyOekcSg',
  's2pxukIEt0uDeGVJmZayOw',
  's9SmYVytgUGyhm5QzG-nXQ',
  'sIxmxH4QOkOywSqbprrXWQ',
  'sJ18vxgV2UmdXUn0H8kf9Q',
  'sQTKYtB0CUCs8SEqtdB24A',
  'sYUm4FeWcEu4GhZ5j6Ozhg',
  'sqWDt8h6z0edpKKbrs47BA',
  'szXfWMZZ9E2_KlAJUCyFpA',
  't5-kXqrsnk-Fstoij5NXKg',
  't9RydJF9Y0mEVfwg8P7fgg',
  'tAAL2-eTDkeEsE8QNYt_TA',
  'tBGpwvu5Y0aQi4gCx7L8OA',
  'tCieqntK8UeZylRBjkAZpg',
  'tIMvEWO9VkWFFuC3o8oftw',
  'tSPl5ZGWcE-HXsBYuTnBrw',
  'tSXZ543Tg0yDba4jzq4MkA',
  'tcjonE1ElEe6Uqf5fRYDhA',
  'tjqr2qa7lEiG1FPAEOjOOA',
  'u8t2IdFZLUKgaj2onX3ayw',
  'uGVFydNSokCXFAmXu3aceQ',
  'uwmFf9R2GESdLwhij-SiQg',
  'vCreu4WHgECfpxtsKI27IA',
  'vXL0rrAk70SFxJlaJk0uqQ',
  'vbop0XlSb0K8Gtg-DTTB5A',
  'vfbN3F3_40SuEzx-4ehbSw',
  'vwoL9Bo_nEq59nacwaNw8g',
  'w7KbLQHg60uIUsgHSFht5g',
  'wDTVvk8o3ke8lmWObz5EZg',
  'wYNE5Ld2SEWNhkc1aHxhLA',
  'wfi9QZxy0UCB4cQH03DQrg',
  'wx--2TPTdEuGAqLCjs9Qag',
  'wykSne2JOE6Co1ZUWZLAhg',
  'x9ntSHto50GpNWPwYCLUEg',
  'xHOwjwpXd0GDkvBz2VqieA',
  'xRtKWR-D40GUW43R0EFpNg',
  'xSBwLYY3jUaPkBwAKDmlKg',
  'xVsGTCJHwUWBwEl2EAuDHw',
  'xdvcC6ImUEqBuYczOmd75w',
  'xf8N5LJbAEGrk0IE2O8Gqw',
  'xr45B5QC4EyKXThtwZto_A',
  'xseLBCN-AE-vk-o7Q_LpPw',
  'y-2Bk9BZB0uzb5ZCAo9N2w',
  'yQPISrnNMU6yZm9s4oHoEQ',
  'yvqSbK2czkS2sUCRdrGaEw',
  'z1PL1Y_4FEuHyOp9etHt7w',
  'z69f5AFqMEGKcHRUg7iidg',
  'z7Ygbx3SfkulimiOxmrMig',
  'zVCWAhBPeEW663Rlt7n5Fg',
  'zYvz4ZhBr0O6g-hj4Mxh6w',
  'zvyPvdERRU2dBXhNdrDKsw'
);
