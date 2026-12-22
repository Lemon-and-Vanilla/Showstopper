/* Entry point for the page: loads each part in order. app (shared helpers + Lights screen) first, then the frame
   (sidebar, screen switching, Ctrl+K), the 3D view,
   the House screen (layout.ts draws; houseprops / houseguide / housestrip / housetest build the screen around it), the Lights screen (it draws the house too), Home, the Shows screen layout, the Shows editor and the Schedule screen. */
import "./errlog";
import "./app";
import "./shell";
import "./view3d";
import "./layout";
import "./houseprops";
import "./houseguide";
import "./housestrip";
import "./lights";
import "./home";
import "./showsui";
import "./shows/editor";
import "./automations";
import "./night";
