import "dotenv/config";
import connectDB from "./src/config/db.js";
import { app } from "./app.js";

const port = process.env.PORT || 8000;

connectDB()
    .then(() => {
        const server = app.listen(port, () => {
            console.log(`Server is running at port : ${port}`);
        });

        server.on("error", (error) => {
            console.log("ERR : ", error);
            throw error;
        });
    })
    .catch((err) => {
        console.log("MongoDB connection failed !", err);
    });