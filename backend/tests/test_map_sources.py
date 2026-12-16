"""Map sources: the list of things that make the globe show ground.

These are the installation's property, not one workspace's, and in an air-gapped install they are
the only reason there is a map at all — so the rules worth testing are the ones that decide
whether a source that *looks* saved actually works.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.schemas.map_source import MapSourceCreate, MapSourceUpdate


def source(**overrides):
    return {"name": "Site imagery", "kind": "xyz",
            "url": "http://tiles.local/{z}/{x}/{y}.png", **overrides}


class TestWhatEachKindNeeds:
    def test_a_wms_without_a_layer_name_is_refused(self):
        """A WMS with no layer returns a transparent tile.

        That is indistinguishable from a server that is up and has no data there, so the operator
        would conclude the network was wrong and go looking in the wrong place. Refusing it at the
        point of saving costs one error message and saves an afternoon.
        """
        with pytest.raises(ValidationError, match="layers"):
            MapSourceCreate(**source(kind="wms", url="http://gis.local/wms", config={}))

    def test_a_wms_with_a_layer_name_is_accepted(self):
        assert MapSourceCreate(
            **source(kind="wms", url="http://gis.local/wms", config={"layers": "topo"}),
        ).config["layers"] == "topo"

    def test_a_wmts_also_needs_its_layer(self):
        with pytest.raises(ValidationError, match="layers"):
            MapSourceCreate(**source(kind="wmts", url="http://gis.local/wmts", config={}))

    def test_an_xyz_template_without_placeholders_is_refused(self):
        # Without {z}/{x}/{y} every tile request is the same URL, so the globe shows one image
        # repeated — which reads as a broken tile server rather than a mistyped template.
        with pytest.raises(ValidationError, match=r"\{z\}"):
            MapSourceCreate(**source(url="http://tiles.local/tiles.png"))

    def test_a_tms_is_not_held_to_the_xyz_rule(self):
        # TMS addresses a directory, not a template. Applying the XYZ rule here would reject every
        # valid TMS source.
        assert MapSourceCreate(**source(kind="tms", url="http://tiles.local/tms")).kind == "tms"

    @pytest.mark.parametrize("kind", ["arcgis", "geojson", "terrain"])
    def test_kinds_that_need_only_an_address(self, kind):
        assert MapSourceCreate(**source(kind=kind, url="http://server.local/thing")).kind == kind


class TestWhatIsNotValidated:
    def test_a_server_that_is_down_is_still_a_correct_source(self):
        """Nothing here reaches out to check.

        An integrator configures an installation before the network it will run on exists. A
        reachability check at save time would make that impossible, and would also turn a
        momentary outage into lost configuration.
        """
        assert MapSourceCreate(**source(url="http://192.0.2.1/{z}/{x}/{y}.png")).url


class TestPartialEdits:
    def test_one_field_can_be_sent_alone(self):
        # An opacity slider sends a number. It must not have to restate the URL and the kind.
        patch = MapSourceUpdate(opacity=0.4)
        assert patch.model_dump(exclude_unset=True) == {"opacity": 0.4}

    def test_a_deliberate_false_is_not_mistaken_for_an_omission(self):
        """`exclude_unset`, not `exclude_none`.

        Hiding a layer sends visible=false. With the wrong exclusion that is indistinguishable
        from a client that did not mention visibility, and the layer never hides.
        """
        assert MapSourceUpdate(visible=False).model_dump(exclude_unset=True) == {"visible": False}

    def test_an_empty_patch_changes_nothing(self):
        assert MapSourceUpdate().model_dump(exclude_unset=True) == {}

    def test_opacity_stays_inside_its_range(self):
        with pytest.raises(ValidationError):
            MapSourceUpdate(opacity=1.5)

    def test_an_edit_is_not_held_to_the_kind_rules(self):
        """A source saved before a rule existed must stay editable.

        Otherwise adding a validation rule later would strand every source that predates it: the
        operator could not even turn it off without first making it valid.
        """
        assert MapSourceUpdate(opacity=0.5).opacity == 0.5
